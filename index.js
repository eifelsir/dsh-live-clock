/**
 * dsh-live-clock — per-session live-clock prefix for DeepSeek Harness.
 *
 * Design notes
 * ------------
 * - Binding is per session (`boundSessionIds`), persisted in
 *   `~/.dsh/dsh-live-clock/state.json`, so it survives DSH Desktop restarts.
 * - The request seam is `LlmRuntime.adapterStream`: one function covers every
 *   registered adapter (pi-ai, direct DeepSeek, third-party adapters) and both
 *   the prepared and unprepared dispatch paths. Non-eligible requests get the
 *   original generator back untouched with no copies of options or messages.
 * - Bound requests receive a shallow, copy-on-write copy: only the options
 *   object, the messages array, the target message and its first text block are
 *   new; the frozen session history and the chat transcript are never mutated.
 * - When `stripCacheHints` is on, cache hints are removed from the request
 *   (copy-on-write) and, for pi-ai, from the final wire payload and headers.
 *   The decision travels to the pi-ai layer through an AsyncLocalStorage store
 *   scoped to the transformed stream's iteration, so cache scrubbing happens
 *   for exactly the requests that were actually modified.
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  formatLivePrefix,
  injectLivePrefix,
  readSetting,
  readSettings,
  scrubCacheHeaders,
  scrubWirePayload,
  shouldInject,
  stripCacheHintsFromOptions,
} from './logic.js'

const NS = 'dsh-live-clock'
const PLUGIN = `[${NS}]`
const CORDIS_ORIGINAL = Symbol.for('cordis.original')
const RUNTIME_PATCH = Symbol.for('dsh-live-clock.runtime-dispatch-patch')
const CURRENT_PATCH = Symbol.for('dsh-live-clock.pi-ai-current-patch')

/** How long a bound session id may be; matches the HTTP validator. */
const MAX_SESSION_ID = 200
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

// ---------------------------------------------------------------------------
// Schema (loaded with a profile-anchored fallback so the plugin resolves even
// when it is linked rather than copied into the profile's node_modules).
// ---------------------------------------------------------------------------

async function loadSchema() {
  try {
    const mod = await import('@deepseek-ai/schemastery')
    return mod.default ?? mod
  } catch { /* fall through to the profile copy */ }
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const profileDir = process.env.DSH_PROFILE_DIR || join(home, 'profiles', process.env.DSH_PROFILE || 'desktop')
  const candidates = [
    join(profileDir, 'node_modules', '@deepseek-ai', 'schemastery', 'lib', 'index.mjs'),
  ]
  for (const candidate of candidates) {
    try {
      const mod = await import(pathToFileURL(candidate).href)
      const schema = mod.default ?? mod
      if (typeof schema === 'object' || typeof schema === 'function') return schema
    } catch { /* try the next candidate */ }
  }
  return undefined
}

const Schema = await loadSchema()

export const Config = Schema === undefined
  ? undefined
  : Schema.object({
      enabled: Schema.boolean().default(true).volatile()
        .description('Inject the live-clock prefix into bound sessions.'),
      minContextChars: Schema.natural().default(12000).volatile()
        .description('Minimum context characters before the prefix is considered.'),
      probability: Schema.number().step(0.01).min(0).max(1).default(0.65).volatile()
        .description('Chance (0–1) that an eligible request receives the prefix.'),
      stripCacheHints: Schema.boolean().default(true).volatile()
        .description('Remove prompt-cache hints from modified requests and their wire payload.'),
      skipAuxiliary: Schema.boolean().default(true).volatile()
        .description('Skip requests that carry a purpose (titles, summaries, helpers).'),
    })

export const name = NS

// ---------------------------------------------------------------------------
// Bound-session persistence
// ---------------------------------------------------------------------------

function stateFilePath() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  return join(home, NS, 'state.json')
}

function sanitizeSessionId(value) {
  if (typeof value !== 'string') return undefined
  const id = value.trim()
  if (id.length === 0 || id.length > MAX_SESSION_ID || CONTROL_CHARS.test(id)) return undefined
  return id
}

function loadBound(file) {
  const set = new Set()
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const list = parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.boundSessionIds)
      ? parsed.boundSessionIds
      : []
    for (const item of list) {
      const id = sanitizeSessionId(item)
      if (id !== undefined) set.add(id)
    }
  } catch { /* first run or unreadable state: start unbound */ }
  return set
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Serialize state writes and replace the file atomically. */
function createBoundStore(file) {
  let writeTail = Promise.resolve()

  async function replaceFile(tmp, target) {
    let lastError
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await rename(tmp, target)
        return
      } catch (error) {
        lastError = error
        // Windows: a scanner or reader can hold the file for a few milliseconds.
        const code = error !== null && typeof error === 'object' ? error.code : undefined
        if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw error
        await new Promise(resolve => setTimeout(resolve, 15 * (attempt + 1)))
      }
    }
    throw lastError
  }

  function queueWrite(ids) {
    const snapshot = [...ids]
    const run = async () => {
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
      try {
        await writeFile(tmp, `${JSON.stringify({ version: 1, boundSessionIds: snapshot }, null, 2)}\n`, 'utf8')
        await replaceFile(tmp, file)
      } catch (error) {
        try { await rm(tmp, { force: true }) } catch { /* best-effort cleanup */ }
        throw error
      }
    }
    const task = writeTail.then(run, run)
    writeTail = task.then(() => undefined, () => undefined)
    return task
  }

  return { queueWrite }
}

// ---------------------------------------------------------------------------
// Small object helpers
// ---------------------------------------------------------------------------

function objectOf(value) {
  return value !== null && typeof value === 'object' ? value : undefined
}

/** Cordis service proxies expose the underlying service instance here. */
function runtimeObjectOf(value) {
  const object = objectOf(value)
  if (object === undefined) return undefined
  return objectOf(object[CORDIS_ORIGINAL]) ?? object
}

const NOOP_HANDLE = Object.freeze({ active: false, dispose() {} })

/**
 * Build the dispatch interceptor. Exported for tests: `readSettings` may be any
 * getter returning normalized settings, `bound` the live bound-session set.
 */
export function createInterceptor(readSettings, bound) {
  return function runInterceptor(options, next) {
    let nextOptions = options
    let store
    try {
      const settings = readSettings()
      if (shouldInject(options, settings, bound)) {
        const injected = injectLivePrefix(options, formatLivePrefix())
        if (injected !== null) {
          nextOptions = settings.stripCacheHints ? stripCacheHintsFromOptions(injected) : injected
          if (settings.stripCacheHints) {
            store = { sessionId: options.sessionId, stripCacheHints: true }
          }
        }
      }
    } catch {
      nextOptions = options
      store = undefined
    }
    const stream = next(nextOptions)
    return store === undefined ? stream : carryRequestContext(stream, store)
  }
}

function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store' } })
}

function failure(code, message, status = 400) {
  return json({ ok: false, error: { code: `${NS}/${code}`, message } }, status)
}

// ---------------------------------------------------------------------------
// Request context propagation
// ---------------------------------------------------------------------------

/** One store per transformed bound request, carried through its iteration. */
const requestContext = new AsyncLocalStorage()

/** Wrap an async iterable so every pull runs under the request's store. */
function carryRequestContext(stream, store) {
  const direct = objectOf(stream)
  if (direct === undefined || typeof direct[Symbol.asyncIterator] !== 'function') return stream
  let iterator
  try { iterator = stream[Symbol.asyncIterator]() } catch { return stream }
  const iter = objectOf(iterator)
  if (iter === undefined || typeof iter.next !== 'function') return stream
  const wrapped = {
    [Symbol.asyncIterator]() { return wrapped },
    next(...args) { return requestContext.run(store, () => iter.next(...args)) },
  }
  if (typeof iter.return === 'function') {
    wrapped.return = (...args) => requestContext.run(store, () => iter.return(...args))
  }
  if (typeof iter.throw === 'function') {
    wrapped.throw = (...args) => requestContext.run(store, () => iter.throw(...args))
  }
  return wrapped
}

// ---------------------------------------------------------------------------
// LlmRuntime dispatch patch
// ---------------------------------------------------------------------------

/** Patch `runtime.adapterStream` once; refcounted across plugin instances. */
function installRuntimePatch(runtime, run) {
  if (runtime === undefined || typeof runtime.adapterStream !== 'function') return NOOP_HANDLE
  const stored = objectOf(runtime[RUNTIME_PATCH])
  if (stored !== undefined && runtime.adapterStream === stored.wrapped && typeof stored.users === 'number') {
    stored.users += 1
    let alive = true
    return {
      get active() { return alive && stored.users > 0 },
      dispose() {
        if (!alive) return
        alive = false
        releaseRuntimePatch(runtime, stored)
      },
    }
  }
  const original = runtime.adapterStream
  const hadOwn = Object.prototype.hasOwnProperty.call(runtime, 'adapterStream')
  const state = { original, users: 1, hadOwn, wrapped: undefined }
  const wrapped = function (options, prepared) {
    return run(options, nextOptions => original.call(this, nextOptions, prepared))
  }
  state.wrapped = wrapped
  runtime.adapterStream = wrapped
  Object.defineProperty(runtime, RUNTIME_PATCH, { configurable: true, value: state })
  let alive = true
  return {
    get active() { return alive && state.users > 0 },
    dispose() {
      if (!alive) return
      alive = false
      releaseRuntimePatch(runtime, state)
    },
  }
}

function releaseRuntimePatch(runtime, state) {
  if (state.users <= 0) return
  state.users -= 1
  if (state.users > 0) return
  if (runtime.adapterStream === state.wrapped) {
    if (state.hadOwn) runtime.adapterStream = state.original
    else delete runtime.adapterStream
  }
  if (runtime[RUNTIME_PATCH] === state) delete runtime[RUNTIME_PATCH]
}

// ---------------------------------------------------------------------------
// pi-ai snapshot proxy: scrubs the final wire payload only for transformed
// bound requests (the decision is read from AsyncLocalStorage).
// ---------------------------------------------------------------------------

const proxiedModels = new WeakMap()
const proxiedSnapshots = new WeakMap()

function modelsWithPayloadScrub(models) {
  const cached = proxiedModels.get(models)
  if (cached !== undefined) return cached
  const proxy = new Proxy(models, {
    get(target, property, receiver) {
      if (property !== 'streamSimple') return Reflect.get(target, property, receiver)
      const streamSimple = Reflect.get(target, property, target)
      if (typeof streamSimple !== 'function') return streamSimple
      return function streamSimpleWithScrub(model, context, options) {
        const store = requestContext.getStore()
        if (store === undefined || store.stripCacheHints !== true) {
          return streamSimple.call(target, model, context, options)
        }
        const prior = objectOf(options) !== undefined && typeof options.onPayload === 'function'
          ? options.onPayload
          : undefined
        const onPayload = async (params, resolvedModel) => {
          const produced = prior === undefined ? undefined : await prior(params, resolvedModel)
          const targetParams = produced === undefined ? params : produced
          try { scrubWirePayload(targetParams) } catch { /* never fail a request over scrubbing */ }
          return targetParams
        }
        const nextOptions = objectOf(options) === undefined
          ? { onPayload }
          : { ...options, onPayload }
        return streamSimple.call(target, model, context, nextOptions)
      }
    },
  })
  proxiedModels.set(models, proxy)
  return proxy
}

function snapshotWithPayloadScrub(snapshot) {
  const cached = proxiedSnapshots.get(snapshot)
  if (cached !== undefined) return cached
  const models = objectOf(snapshot.models)
  if (models === undefined || typeof models.streamSimple !== 'function') return snapshot
  const proxied = new Proxy(snapshot, {
    get(target, property, receiver) {
      if (property === 'models') return modelsWithPayloadScrub(models)
      return Reflect.get(target, property, receiver)
    },
  })
  proxiedSnapshots.set(snapshot, proxied)
  return proxied
}

/** Wrap `adapter.current()`; refcounted per adapter with a shared state symbol. */
function installCurrentPatch(adapter) {
  const target = objectOf(adapter)
  if (target === undefined || typeof target.current !== 'function') return NOOP_HANDLE
  const stored = objectOf(target[CURRENT_PATCH])
  if (stored !== undefined && target.current === stored.wrapped) {
    stored.users += 1
    let alive = true
    return {
      get active() { return alive && stored.users > 0 },
      dispose() {
        if (!alive) return
        alive = false
        releaseCurrentPatch(target, stored)
      },
    }
  }
  const original = target.current
  const state = { original, users: 1, wrapped: undefined }
  const wrapped = function (...args) {
    const snapshot = original.apply(this, args)
    return objectOf(snapshot) === undefined ? snapshot : snapshotWithPayloadScrub(snapshot)
  }
  state.wrapped = wrapped
  target.current = wrapped
  Object.defineProperty(target, CURRENT_PATCH, { configurable: true, value: state })
  let alive = true
  return {
    get active() { return alive && state.users > 0 },
    dispose() {
      if (!alive) return
      alive = false
      releaseCurrentPatch(target, state)
    },
  }
}

function releaseCurrentPatch(target, state) {
  if (state.users <= 0) return
  state.users -= 1
  if (state.users > 0) return
  if (target.current === state.wrapped) target.current = state.original
  if (target[CURRENT_PATCH] === state) delete target[CURRENT_PATCH]
}

/** Track the adapters currently registered in the runtime and keep their `current` proxied. */
function createAdapterProxyWatch(runtime) {
  const installed = new Map()
  let disposed = false
  const refresh = () => {
    if (disposed || runtime === undefined) return
    const adapters = runtime.adapters
    if (!(adapters instanceof Map)) return
    const seen = new Set()
    for (const registration of adapters.values()) {
      const adapter = objectOf(objectOf(registration) === undefined ? undefined : registration.adapter)
      if (adapter === undefined || typeof adapter.current !== 'function') continue
      seen.add(adapter)
      if (!installed.has(adapter)) installed.set(adapter, installCurrentPatch(adapter))
    }
    for (const [adapter, handle] of installed) {
      if (seen.has(adapter)) continue
      handle.dispose()
      installed.delete(adapter)
    }
  }
  return {
    refresh,
    dispose() {
      if (disposed) return
      disposed = true
      for (const handle of installed.values()) handle.dispose()
      installed.clear()
    },
  }
}

// ---------------------------------------------------------------------------
// Plugin apply
// ---------------------------------------------------------------------------

export function apply(ctx, config) {
  const file = stateFilePath()
  const bound = loadBound(file)
  const { queueWrite } = createBoundStore(file)
  const log = ctx.logger

  const readAllSettings = () => readSettings(config)

  /** Mutate the bound set with rollback when the state file cannot be written. */
  async function mutateBound(mutate) {
    const before = [...bound]
    const changed = mutate()
    if (changed === false) return [...bound]
    try {
      await queueWrite(bound)
    } catch (error) {
      bound.clear()
      for (const id of before) bound.add(id)
      throw error
    }
    return [...bound]
  }

  const bindSession = id => mutateBound(() => {
    if (bound.has(id)) return false
    bound.add(id)
    return true
  })
  const unbindSession = id => mutateBound(() => {
    if (!bound.has(id)) return false
    bound.delete(id)
    return true
  })
  const clearBound = () => mutateBound(() => {
    if (bound.size === 0) return false
    bound.clear()
    return true
  })

  // Bindings can change from another browser tab, the header toggle, the
  // settings page, or /liveclock. Browser halves re-read the state on focus,
  // on a slow visible-tab poll, and after their own writes.

  const stateValue = () => ({
    boundSessionIds: [...bound],
    settings: readAllSettings(),
  })

  const runInterceptor = createInterceptor(readAllSettings, bound)

  // --- model dispatch ------------------------------------------------------
  ctx.inject(['llm'], (scope) => {
    scope.effect(() => {
      const runtime = runtimeObjectOf(scope.llm)
      const runtimeHandle = installRuntimePatch(runtime, runInterceptor)
      const watch = createAdapterProxyWatch(runtime)
      const offAdapters = scope.on('llm/adapters-updated', () => { watch.refresh() }, { global: true })
      watch.refresh()
      return () => {
        offAdapters?.()
        watch.dispose()
        runtimeHandle.dispose()
      }
    }, `${PLUGIN}: llm dispatch`)
  })

  // --- pi-ai request headers: scrub cache hints on transformed requests ----
  ctx.effect(() => {
    const listener = (request, headers, next) => {
      const result = next()
      try {
        const store = requestContext.getStore()
        if (store !== undefined && store.stripCacheHints === true) return scrubCacheHeaders(result)
      } catch { /* never fail a request over header scrubbing */ }
      return result
    }
    return ctx.on('llm-pi-ai/request-headers', listener, { global: true, prepend: true })
  }, `${PLUGIN}: pi-ai headers`)

  // --- settings presentation: our own page instead of the generated one ----
  ctx.inject(['settings'], (scope) => {
    ctx.effect(() => {
      try {
        return scope.settings.configure({ auto: false }, ctx.fiber)
      } catch {
        return () => {}
      }
    }, `${PLUGIN}: settings presentation`)
  })

  // --- slash command -------------------------------------------------------
  ctx.inject(['commands'], (scope) => {
    scope.effect(() => scope.commands.register({
      name: 'liveclock',
      description: 'Turn the live-clock prefix on or off for this session.',
      input: { hint: 'on | off | status' },
      handler: async (invocation) => {
        const sessionId = sanitizeSessionId(invocation?.agent?.session?.id)
        const argument = typeof invocation?.rawInput === 'string' ? invocation.rawInput.trim().toLowerCase() : ''
        if (sessionId === undefined) {
          return { kind: 'error', text: 'Live clock needs an active session.' }
        }
        if (argument === 'on') {
          try {
            await bindSession(sessionId)
          } catch (error) {
            return { kind: 'error', text: `Live clock could not save its state: ${messageOf(error)}` }
          }
          const settings = readAllSettings()
          return {
            kind: 'success',
            text: settings.enabled
              ? 'Live clock is ON for this session.'
              : 'This session is now bound, but the Live Clock plugin is disabled in Settings.',
          }
        }
        if (argument === 'off') {
          try {
            await unbindSession(sessionId)
          } catch (error) {
            return { kind: 'error', text: `Live clock could not save its state: ${messageOf(error)}` }
          }
          return { kind: 'success', text: 'Live clock is OFF for this session.' }
        }
        if (argument === 'status') {
          const settings = readAllSettings()
          const onOff = bound.has(sessionId) ? 'ON' : 'OFF'
          return {
            kind: 'success',
            text: `Live clock is ${onOff} for this session. Plugin enabled: ${settings.enabled ? 'yes' : 'no'}; `
              + `min context chars: ${settings.minContextChars}; probability: ${settings.probability}; `
              + `strip cache hints: ${settings.stripCacheHints ? 'yes' : 'no'}; skip auxiliary: ${settings.skipAuxiliary ? 'yes' : 'no'}.`,
          }
        }
        return { kind: 'error', text: 'Usage: /liveclock on | off | status' }
      },
    }), `${PLUGIN}: /liveclock command`)
  })

  // --- authenticated host routes for the browser half ----------------------
  ctx.inject(['connection'], (scope) => {
    const register = (endpoint, handler) => {
      scope.effect(() => scope.connection.fetch.register({
        path: `/api/${NS}/${endpoint}`,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: handler,
      }), `${PLUGIN}: ${endpoint} route`)
    }

    register('state', async () => {
      try {
        return json({ ok: true, value: stateValue() })
      } catch (error) {
        return failure('internal', messageOf(error), 500)
      }
    })

    register('bind', async (request) => {
      let body
      try { body = await request.json() } catch { return failure('bad-request', 'Body must be JSON.') }
      const sessionId = sanitizeSessionId(objectOf(body) === undefined ? undefined : body.sessionId)
      if (sessionId === undefined) {
        return failure('bad-request', 'sessionId must be a non-empty string of at most 200 characters.')
      }
      try {
        await bindSession(sessionId)
        return json({ ok: true, value: stateValue() })
      } catch (error) {
        return failure('persistence-failed', messageOf(error), 500)
      }
    })

    register('unbind', async (request) => {
      let body
      try { body = await request.json() } catch { return failure('bad-request', 'Body must be JSON.') }
      const sessionId = sanitizeSessionId(objectOf(body) === undefined ? undefined : body.sessionId)
      if (sessionId === undefined) {
        return failure('bad-request', 'sessionId must be a non-empty string of at most 200 characters.')
      }
      try {
        await unbindSession(sessionId)
        return json({ ok: true, value: stateValue() })
      } catch (error) {
        return failure('persistence-failed', messageOf(error), 500)
      }
    })

    register('clear', async () => {
      try {
        await clearBound()
        return json({ ok: true, value: stateValue() })
      } catch (error) {
        return failure('persistence-failed', messageOf(error), 500)
      }
    })
  })

  log?.info?.(`${PLUGIN}: ready — ${bound.size} bound session(s); state at ${file}`)
}

export const __testing = {
  loadSchema,
  stateFilePath,
  sanitizeSessionId,
  installRuntimePatch,
  installCurrentPatch,
  snapshotWithPayloadScrub,
  modelsWithPayloadScrub,
  carryRequestContext,
  requestContext,
  createInterceptor,
  readSetting,
  formatLivePrefix,
  shouldInject,
  injectLivePrefix,
  readSettings,
  scrubWirePayload,
  scrubCacheHeaders,
  stripCacheHintsFromOptions,
}

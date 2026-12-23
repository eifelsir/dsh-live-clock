/**
 * Pure request-shaping helpers for dsh-live-clock.
 *
 * Nothing in this module imports a host package, touches the filesystem, or
 * mutates its input: every transformation is copy-on-write so the frozen
 * request, session log and chat transcript stay exactly as the host built
 * them. The host entry wires these helpers into the adapter stream seam.
 */

/** Symbol-shaped config fields this plugin treats as cache hints on requests. */
const CACHE_HINT_KEYS = new Set([
  'cache_control',
  'prompt_cache_key',
  'prompt_cache_retention',
  'prompt_cache_options',
  'prompt_cache_control',
])

/**
 * Whether a key names a cache hint this plugin removes.
 * @param {string} key - own property name.
 * @returns {boolean}
 */
export function isCacheHintKey(key) {
  return typeof key === 'string' && (CACHE_HINT_KEYS.has(key) || key.startsWith('prompt_cache_'))
}

/**
 * Whether a setting ref resolves through `{ get(): value }` (schemastery volatile).
 * @param {unknown} value
 * @returns {boolean}
 */
function isLiveRef(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function'
}

/** Read one plugin config field, accepting either a live ref or a plain value. */
export function readSetting(config, key, fallback) {
  let value
  if (config !== null && typeof config === 'object' && Object.prototype.hasOwnProperty.call(config, key)) {
    value = config[key]
  }
  if (isLiveRef(value)) {
    try { value = value.get() } catch { value = undefined }
  }
  return value === undefined ? fallback : value
}

/**
 * Normalize the five user-editable settings into concrete, safe values.
 * The defaults match the Config schema; a malformed value never disables the
 * plugin unexpectedly, it falls back to the documented default.
 * @param {object | undefined} config - resolved plugin config (possibly refs).
 */
export function readSettings(config) {
  const enabled = readSetting(config, 'enabled', true)
  const minRaw = readSetting(config, 'minContextChars', 12000)
  const probRaw = readSetting(config, 'probability', 0.65)
  const stripRaw = readSetting(config, 'stripCacheHints', true)
  const skipRaw = readSetting(config, 'skipAuxiliary', true)
  const min = typeof minRaw === 'number' && Number.isFinite(minRaw) && minRaw >= 0 ? Math.floor(minRaw) : 12000
  const probability = typeof probRaw === 'number' && Number.isFinite(probRaw) && probRaw >= 0 && probRaw <= 1 ? probRaw : 0.65
  return {
    enabled: enabled === true,
    minContextChars: min,
    probability,
    stripCacheHints: stripRaw === true,
    skipAuxiliary: skipRaw === true,
  }
}

/**
 * Count reusable "context characters" without allocating: the length of a
 * top-level system string plus every textual block in the messages. Images,
 * tool schemas and reasoning blocks do not contribute.
 * @param {object} options - GenerateOptions-shaped request.
 * @returns {number}
 */
export function countContextChars(options) {
  if (options === null || typeof options !== 'object') return 0
  let total = typeof options.system === 'string' ? options.system.length : 0
  const messages = options.messages
  if (!Array.isArray(messages)) return total
  for (const message of messages) {
    if (message === null || typeof message !== 'object') continue
    const content = message.content
    if (typeof content === 'string') { total += content.length; continue }
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
        total += block.text.length
      }
    }
  }
  return total
}

/**
 * Decide whether a request is eligible for a time prefix. Evaluated before any
 * allocation, so unbound sessions and disabled switches take the zero-cost path.
 * @param {object} options - GenerateOptions-shaped request.
 * @param {{enabled:boolean,minContextChars:number,probability:number,skipAuxiliary:boolean}} settings
 * @param {Set<string>} bound - bound session ids.
 * @param {() => number} [random] - injectable RNG for tests.
 * @returns {boolean}
 */
export function shouldInject(options, settings, bound, random = Math.random) {
  if (options === null || typeof options !== 'object') return false
  if (settings === null || typeof settings !== 'object' || settings.enabled !== true) return false
  const sessionId = options.sessionId
  if (typeof sessionId !== 'string' || sessionId.length === 0) return false
  if (!(bound instanceof Set) || !bound.has(sessionId)) return false
  if (settings.skipAuxiliary === true && options.purpose !== undefined) return false
  if (countContextChars(options) < settings.minContextChars) return false
  const probability = settings.probability
  if (typeof probability !== 'number' || !(probability > 0)) return false
  if (probability < 1 && !(random() < probability)) return false
  return true
}

const two = (value) => String(value).padStart(2, '0')

/**
 * The local-time prefix text, with the zone offset derived from the host clock.
 * @param {Date} [date] - instant to render; defaults to now.
 * @returns {string} e.g. `[Current local time: 2026-12-22 18:05:09 (UTC+8)]`
 */
export function formatLivePrefix(date = new Date()) {
  const year = date.getFullYear()
  const month = two(date.getMonth() + 1)
  const day = two(date.getDate())
  const hours = two(date.getHours())
  const minutes = two(date.getMinutes())
  const seconds = two(date.getSeconds())
  const offsetMinutes = -date.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMinutes)
  const offHours = Math.floor(abs / 60)
  const offMins = abs % 60
  const zone = offMins === 0 ? `UTC${sign}${offHours}` : `UTC${sign}${offHours}:${two(offMins)}`
  return `[Current local time: ${year}-${month}-${day} ${hours}:${minutes}:${seconds} (${zone})]`
}

/** Combine the prefix ahead of an existing prompt without losing its text. */
function withPrefixText(prefix, text) {
  return typeof text === 'string' && text.length > 0 ? `${prefix}\n\n${text}` : prefix
}

/** Find the first text block of a message that carries any text (possibly empty). */
function firstTextBlockIndex(content) {
  for (let i = 0; i < content.length; i += 1) {
    const block = content[i]
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') return i
  }
  return -1
}

/** Whether a message carries at least one non-empty text block (or a non-empty string content). */
function messageHasText(message) {
  if (message === null || typeof message !== 'object') return false
  const content = message.content
  if (typeof content === 'string') return content.length > 0
  if (!Array.isArray(content)) return false
  for (const block of content) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) return true
  }
  return false
}

/**
 * Locate the injection target:
 *   1. a non-empty top-level `options.system` string (it precedes history
 *      system messages in every known adapter);
 *   2. otherwise the first system-role message that carries text;
 *   3. otherwise the first message with non-empty text (the documented
 *      fallback when a request has no system prompt at all).
 * @returns {{kind:'system'|'message', index:number}|null}
 */
function locateTarget(options) {
  if (typeof options.system === 'string' && options.system.length > 0) return { kind: 'system', index: -1 }
  const messages = options.messages
  if (!Array.isArray(messages)) return null
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]
    if (message === null || typeof message !== 'object') continue
    if (message.role === 'system' && messageHasText(message)) return { kind: 'message', index: i }
  }
  for (let i = 0; i < messages.length; i += 1) {
    if (messageHasText(messages[i])) return { kind: 'message', index: i }
  }
  return null
}

/**
 * Build a shallow, copy-on-write copy of a request with the prefix placed at
 * the very start of the system prompt (or the documented fallback). The input
 * request and its messages/blocks are never mutated.
 * @param {object} options - GenerateOptions-shaped request.
 * @param {string} prefix
 * @returns {object|null} transformed request, or null when nothing is injectable.
 */
export function injectLivePrefix(options, prefix) {
  if (options === null || typeof options !== 'object') return null
  const target = locateTarget(options)
  if (target === null) return null

  if (target.kind === 'system') {
    return { ...options, system: withPrefixText(prefix, options.system) }
  }

  const messages = options.messages
  const message = messages[target.index]
  const content = message.content

  if (typeof content === 'string') {
    const nextMessage = { ...message, content: withPrefixText(prefix, content) }
    const nextMessages = [...messages]
    nextMessages[target.index] = nextMessage
    return { ...options, messages: nextMessages }
  }

  const blockIndex = firstTextBlockIndex(content)
  if (blockIndex === -1) return null
  const block = content[blockIndex]
  const nextContent = [...content]
  nextContent[blockIndex] = { ...block, text: withPrefixText(prefix, block.text) }
  const nextMessage = { ...message, content: nextContent }
  const nextMessages = [...messages]
  nextMessages[target.index] = nextMessage
  return { ...options, messages: nextMessages }
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Copy-on-write removal of cache hints (`cache_control`, any `prompt_cache_*`)
 * from a harness request and its nested messages/tools. Returns the original
 * reference when no such key exists, so clean requests allocate nothing beyond
 * the recursive scan.
 * @param {unknown} value
 * @param {WeakMap<object, object>} [memo]
 * @returns {unknown}
 */
export function stripCacheHintsFromOptions(value, memo = new WeakMap()) {
  if (value === null || typeof value !== 'object') return value
  if (memo.has(value)) return memo.get(value)

  if (Array.isArray(value)) {
    memo.set(value, value)
    let changed = false
    const out = new Array(value.length)
    for (let i = 0; i < value.length; i += 1) {
      const next = stripCacheHintsFromOptions(value[i], memo)
      out[i] = next
      if (next !== value[i]) changed = true
    }
    if (!changed) return value
    memo.set(value, out)
    return out
  }

  if (!isPlainObject(value)) return value
  memo.set(value, value)
  let changed = false
  const out = {}
  for (const key of Object.keys(value)) {
    if (isCacheHintKey(key)) { changed = true; continue }
    const current = value[key]
    const next = stripCacheHintsFromOptions(current, memo)
    out[key] = next
    if (next !== current) changed = true
  }
  if (!changed) return value
  for (const symbol of Object.getOwnPropertySymbols(value)) {
    if (Object.prototype.propertyIsEnumerable.call(value, symbol)) out[symbol] = value[symbol]
  }
  memo.set(value, out)
  return out
}

/**
 * Mutating scrub for final wire JSON (pi-ai `onPayload`). The object handed to
 * `onPayload` is a fresh provider payload, so removing hint members in place is
 * safe. Returns true when anything was removed.
 * @param {unknown} value
 * @param {WeakSet<object>} [seen]
 * @returns {boolean}
 */
export function scrubWirePayload(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  let changed = false
  if (Array.isArray(value)) {
    for (const item of value) {
      if (scrubWirePayload(item, seen)) changed = true
    }
    return changed
  }
  if (!isPlainObject(value)) return false
  for (const key of Object.keys(value)) {
    if (isCacheHintKey(key)) {
      delete value[key]
      changed = true
      continue
    }
    const child = value[key]
    if (child !== null && typeof child === 'object' && (Array.isArray(child) || isPlainObject(child))) {
      if (scrubWirePayload(child, seen)) changed = true
    }
  }
  return changed
}

/**
 * Whether a header name carries cache hints.
 * @param {string} name
 * @returns {boolean}
 */
export function isCacheHintHeaderName(name) {
  const lower = String(name).toLowerCase()
  return lower === 'cache-control'
    || lower === 'prompt-cache'
    || lower.startsWith('prompt-cache-')
    || lower === 'anthropic-cache-control'
    || lower.startsWith('x-prompt-cache')
}

/**
 * Remove cache-hint headers from either a Headers instance or a plain record,
 * preserving the input's kind and every unrelated header.
 * @param {Headers|Record<string,string>|unknown} headers
 * @returns {unknown}
 */
export function scrubCacheHeaders(headers) {
  if (headers === null || typeof headers !== 'object') return headers
  // WHATWG Headers (global in Node and the browser).
  if (typeof headers.delete === 'function' && typeof headers.forEach === 'function' && typeof headers.get === 'function') {
    const names = []
    try {
      headers.forEach((_value, name) => { if (isCacheHintHeaderName(name)) names.push(name) })
      for (const name of names) headers.delete(name)
    } catch { /* leave foreign header objects untouched */ }
    return headers
  }
  if (!isPlainObject(headers)) return headers
  let copy = null
  for (const name of Object.keys(headers)) {
    if (!isCacheHintHeaderName(name)) continue
    if (copy === null) copy = { ...headers }
    delete copy[name]
  }
  return copy === null ? headers : copy
}

export const __testing = {
  CACHE_HINT_KEYS,
  isPlainObject,
  locateTarget,
  withPrefixText,
}

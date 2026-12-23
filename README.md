# dsh-live-clock

A DeepSeek Harness (DSH) Desktop plugin that puts one line of current local
time at the very front of the request context — **only for sessions you bind**,
per session, across model and provider switches.

```
[Current local time: 2026-12-22 21:10:45 (UTC+8)]
```

No system-prompt extension and no Provider configuration is involved: the
plugin intercepts the model dispatch seam (`LlmRuntime.adapterStream`), so it
covers every adapter (pi-ai, direct DeepSeek, third-party adapters) and both
the prepared and unprepared paths.

## Requirements

- DSH Desktop `0.2.2-rc.1` or newer (tested on `0.2.2-rc.3`).
- Node.js 22.19+.

## Install

Clone the repository somewhere on disk:

```
git clone https://github.com/eifelsir/dsh-live-clock.git
```

Then, in DSH: settings → Plugin manager → install from local path, pointing at
the cloned directory. Or with the bundled manager tool:

```
plugin_manager action=install_bundle target="<absolute path to the cloned directory>"
```

The package declares `dsh.bundle.patch` (`cordis.patch.yml`), which mounts the
host half, and `dsh.client`, which serves `client.js` to the web shell. Peer
dependencies `@deepseek-ai/cordis` and `@deepseek-ai/schemastery` are supplied
by the profile; nothing else is needed.

## Using it

- **Session header toggle** — "实时时钟 / Live Clock" next to the session title.
  Click to bind or unbind the *current* session. A dot at the end shows the
  on state; the button is tinted blue when this session is bound and amber when
  it is bound but the plugin is switched off in Settings.
- **Slash commands** — in the composer:
  - `/liveclock on` — bind this session
  - `/liveclock off` — unbind this session
  - `/liveclock status` — show binding and current settings
- **Settings → Live Clock** — all behaviour switches and the bound-session
  list (remove one, clear all). Changes take effect on the next request; no
  restart or reload.

## Settings

| field | default | effect |
| --- | --- | --- |
| `enabled` | `true` | master switch |
| `minContextChars` | `12000` | minimum count of context characters (`options.system` + text blocks of messages) before injection is considered |
| `probability` | `0.65` | chance that an eligible request gets the prefix; `1` always, `0` never |
| `stripCacheHints` | `true` | remove `prompt_cache_key`, `cache_control` and other cache hints from modified requests, the final wire payload and headers |
| `skipAuxiliary` | `true` | skip requests carrying a `purpose` (titles, summaries, helper calls) |

These five live in the profile's plugin config entry (`dsh-live-clock` in the
profile patch) and are marked volatile, so they apply live through the
config-change path without remounting the plugin.

## What exactly is changed

The plugin intercepts `LlmRuntime.adapterStream(options, prepared)` — the single
function every adapter dispatch goes through — and evaluates the gate
*before allocating anything*:

1. plugin enabled;
2. `options.sessionId` is a non-empty string and is in `boundSessionIds`;
3. if `skipAuxiliary`, `options.purpose` is absent;
4. context characters `>= minContextChars`;
5. probability gate (`Math.random() < probability`).

If the gate misses, `next(options)` is called with the **same object** and the
stream returned by the adapter is handed back untouched. Unbound sessions thus
compare a boolean and return.

When the gate hits, a shallow copy of `options` is built (only the options
object, the `messages` array, the target message and its first text block are
new; every other message keeps its identity), the prefix is placed:

1. at the top-level `options.system` string when present, else
2. at the start of the first system-role message with text, else
3. at the start of the first non-empty text block of the first message.

Nothing is mutated: requests from the agent loop are deeply frozen, and the
session log keeps its original messages, so the chat transcript and the local
session log show no injected text. `sessionId`, `purpose`, provider, model,
tools and `signal` are carried over unchanged. If nothing is injectable the
original request is used.

With `stripCacheHints`, the transformed copy also drops cache hints
(`cache_control`, any `prompt_cache_*`) copy-on-write. For pi-ai-backed
providers, where the final wire JSON and headers are produced later inside the
library, the injected stream runs under an `AsyncLocalStorage` store; a proxy
on the adapter's current snapshot composes its `onPayload` and a prepended
`llm-pi-ai/request-headers` waterfall listener removes cache headers — only
while that store is active, i.e. only for requests that were actually
modified. Other sessions and other traffic are never scrubbed.

## Persistence

Bound sessions are kept in:

```
%DSH_HOME%\dsh-live-clock\state.json      (default ~/.dsh/dsh-live-clock/state.json)
```

as `{"version":1,"boundSessionIds":[...]}`, written atomically (temp file +
rename, with retries for transient Windows locks) and serialized through one
write chain. It is loaded synchronously at plugin start, so bindings survive
DSH Desktop restarts. Read-only or missing state simply starts empty.

## Files

| file | role |
| --- | --- |
| `index.js` | host half: Config schema, predicate, dispatch patch, persistence, `/liveclock`, HTTP routes, settings presentation |
| `logic.js` | pure helpers (predicate, time prefix, copy-on-write injection, cache-hint stripping) — no imports, unit-testable |
| `client.js` | browser half: header toggle, settings section, icon, styles |
| `cordis.patch.yml` | bundle patch mounting the row |
| `locale/en.json`, `locale/zh.json` | plugin listing metadata |
| `icon.svg` | plugin icon |

## Host routes

All routes are POST-only, owner-authenticated by the client connection, JSON
in/out, `cache-control: no-store`:

| path | body | response value |
| --- | --- | --- |
| `/api/dsh-live-clock/state` | `{}` | `{boundSessionIds, settings}` |
| `/api/dsh-live-clock/bind` | `{sessionId}` | same as state |
| `/api/dsh-live-clock/unbind` | `{sessionId}` | same as state |
| `/api/dsh-live-clock/clear` | `{}` | same as state |

Errors are `{ok:false, error:{code, message}}` with 400/500.

## Verification

Pure helpers and the host seams (`createInterceptor`, runtime dispatch patch,
pi-ai snapshot proxy, cache scrubbing) are covered by a dependency-free Node
test script. `node --check` passes on all JS files. To check live behaviour:
bind a session with the header toggle, send a message, and confirm in the
provider request (or with `request/header` logs) that the first system text
starts with `[Current local time: ...]`, that an unbound session's log and
request carry no such text, and that `state.json` lists the bound session ids.

## Limitations

- The browser half has no push channel for bound-session changes: it re-reads
  state on window focus, on tab visibility, every 8 s while visible, and after
  its own writes. A binding changed from another window appears within that
  window.
- Header actions are clipped in narrow windows; the toggle collapses to an
  icon-only button under a 480 px container.

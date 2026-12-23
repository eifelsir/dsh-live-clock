/**
 * dsh-live-clock — browser half.
 *
 * Contributes:
 *   1. a session-header toggle ("Live Clock") that binds/unbinds the current
 *      session through the host's authenticated routes;
 *   2. a Settings section with the live-editable switches and the bound-session
 *      list, plus its navigation icon;
 *   3. the stylesheet for both surfaces.
 *
 * The module is a plain `window.__ModuleLoader__` factory; it requires only
 * `react` from the host module table and never imports host UI packages.
 */
window.__ModuleLoader__.load({
  id: 'dsh-live-clock',
  factory: function (require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const NS = 'dsh-live-clock'

    // ------------------------------------------------------------------ copy
    const zh = {
      nav: '实时时钟',
      'header.label': '实时时钟',
      'header.pressed': '实时时钟已开启',
      'header.unpressed': '实时时钟已关闭',
      'header.hintOff': '为这个会话开启实时时钟',
      'header.hintOn': '实时时钟已为这个会话开启，点击关闭',
      'header.hintOnDisabled': '已为这个会话绑定，但插件在设置中被停用',
      'header.hintOffDisabled': '插件在设置中被停用；可以绑定，启用后生效',
      'header.loading': '正在读取实时时钟状态…',
      'header.loadFailed': '读取状态失败：{message}（点击重试）',
      'header.saveFailed': '保存失败：{message}',
      'settings.intro': '为指定的会话在每次请求的上下文最前面加入一行当前本地时间。只影响已绑定的会话，其他会话不受影响。',
      'settings.group.general': '行为',
      'settings.enabled.title': '启用实时时钟',
      'settings.enabled.desc': '总开关。关闭后，所有会话都不会注入时间前缀。',
      'settings.strip.title': '移除缓存提示',
      'settings.strip.desc': '命中注入时清除 prompt_cache_key、cache_control 等缓存提示，避免时间前缀变化导致缓存失效。',
      'settings.skip.title': '跳过辅助请求',
      'settings.skip.desc': '标题生成、摘要等带有 purpose 标记的辅助调用不注入时间前缀。',
      'settings.group.trigger': '触发条件',
      'settings.minChars.title': '最小上下文长度（字符）',
      'settings.minChars.desc': '上下文文本字符数达到该值才会考虑注入，默认 12000。',
      'settings.minChars.invalid': '请输入不小于 0 的整数。',
      'settings.probability.title': '注入概率',
      'settings.probability.desc': '满足条件时每次请求注入的概率，范围 0–1，默认 0.65。',
      'settings.probability.invalid': '请输入 0 到 1 之间的数值。',
      'settings.group.bound': '已绑定会话',
      'settings.bound.desc': '只有列出的会话会注入时间前缀。可在会话标题栏切换，或在输入框执行 /liveclock on、off、status。',
      'settings.bound.empty': '还没有绑定任何会话。',
      'settings.bound.count': '共 {count} 个',
      'settings.bound.remove': '移除',
      'settings.bound.removeAria': '移除会话 {id}',
      'settings.bound.clear': '清空全部',
      'settings.bound.clearConfirm': '确认清空',
      'settings.bound.clearAria': '清空全部绑定会话',
      'settings.bound.actionFailed': '操作失败：{message}',
      'settings.loading': '正在加载…',
      'settings.retry': '重试',
      'settings.loadFailed': '读取绑定列表失败：{message}',
      'settings.unavailable': '设置服务当前不可用，暂时无法修改配置。',
      'settings.notReady': '正在连接设置服务…',
      'settings.saveFailed': '保存失败，请重试。',
      'settings.retryRead': '重新读取绑定列表',
    }
    const en = {
      nav: 'Live Clock',
      'header.label': 'Live Clock',
      'header.pressed': 'Live clock is on',
      'header.unpressed': 'Live clock is off',
      'header.hintOff': 'Turn the live clock on for this session',
      'header.hintOn': 'Live clock is on for this session — click to turn off',
      'header.hintOnDisabled': 'Bound for this session, but the plugin is turned off in Settings',
      'header.hintOffDisabled': 'The plugin is turned off in Settings; you can still bind, and it takes effect once enabled',
      'header.loading': 'Reading live clock state…',
      'header.loadFailed': 'Could not read state: {message} (click to retry)',
      'header.saveFailed': 'Could not save: {message}',
      'settings.intro': 'Adds one line with the current local time at the very front of the context of listed sessions. Unbound sessions are left untouched.',
      'settings.group.general': 'Behaviour',
      'settings.enabled.title': 'Enable live clock',
      'settings.enabled.desc': 'Master switch. When off, no session receives the time prefix.',
      'settings.strip.title': 'Strip cache hints',
      'settings.strip.desc': 'Remove prompt_cache_key, cache_control and similar hints when the prefix is injected, so a changing prefix cannot break caching.',
      'settings.skip.title': 'Skip auxiliary requests',
      'settings.skip.desc': 'Auxiliary calls carrying a purpose (titles, summaries, helpers) are not prefixed.',
      'settings.group.trigger': 'Trigger',
      'settings.minChars.title': 'Minimum context length (characters)',
      'settings.minChars.desc': 'Only requests with at least this many context characters are considered; default 12000.',
      'settings.minChars.invalid': 'Enter an integer of 0 or more.',
      'settings.probability.title': 'Injection probability',
      'settings.probability.desc': 'Chance that an eligible request receives the prefix, from 0 to 1; default 0.65.',
      'settings.probability.invalid': 'Enter a number between 0 and 1.',
      'settings.group.bound': 'Bound sessions',
      'settings.bound.desc': 'Only the sessions listed here are prefixed. Toggle from the session header, or run /liveclock on, off, or status in the composer.',
      'settings.bound.empty': 'No sessions are bound yet.',
      'settings.bound.count': '{count} bound',
      'settings.bound.remove': 'Remove',
      'settings.bound.removeAria': 'Remove session {id}',
      'settings.bound.clear': 'Clear all',
      'settings.bound.clearConfirm': 'Confirm clear',
      'settings.bound.clearAria': 'Clear all bound sessions',
      'settings.bound.actionFailed': 'Action failed: {message}',
      'settings.loading': 'Loading…',
      'settings.retry': 'Retry',
      'settings.loadFailed': 'Could not read bound sessions: {message}',
      'settings.unavailable': 'The settings service is unavailable; changes cannot be made right now.',
      'settings.notReady': 'Connecting to the settings service…',
      'settings.saveFailed': 'Saving failed; please try again.',
      'settings.retryRead': 'Reload the bound-session list',
    }

    // ------------------------------------------------------------------ styles
    const CSS = `
/* Session header toggle — same compact trigger metrics as the job list action. */
.dlc-header {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  padding: 3px 6px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #979da6);
  font-size: 12px;
  line-height: 18px;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.dlc-header:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #4176e6);
  outline-offset: 1px;
  color: var(--dsw-alias-label-secondary, #61666b);
}
@media (hover: hover) {
  .dlc-header:hover:not(:disabled) {
    color: var(--dsw-alias-label-secondary, #61666b);
    background: var(--dsw-alias-interactive-bg-hover, #2631480f);
  }
}
.dlc-header:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active, #2631481a);
}
.dlc-header:disabled {
  opacity: 0.55;
  cursor: default;
}
.dlc-header[data-active="1"] {
  color: var(--dsw-alias-state-business-primary, #4176e6);
}
.dlc-header[data-warn="1"] {
  color: var(--dsw-alias-state-warn-label, #b45309);
}
.dlc-header .dlc-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
}
.dlc-header .dlc-label {
  white-space: nowrap;
}
.dlc-header .dlc-state {
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.35;
}
.dlc-header[data-active="1"] .dlc-state {
  opacity: 1;
}
@container (max-width: 480px) {
  .dlc-header .dlc-label { display: none; }
  .dlc-header { box-sizing: border-box; width: 28px; height: 28px; padding: 0; justify-content: center; gap: 0; }
  .dlc-header .dlc-state { display: none; }
}

/* Settings section. The shell already supplies the section padding/column. */
.dlc-section {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 8px 0;
  font-size: 13px;
  line-height: 22px;
  color: var(--dsw-alias-label-primary, #0f1115);
}
.dlc-intro {
  margin: 0;
  color: var(--dsw-alias-label-secondary, #61666b);
}
.dlc-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dlc-group-title {
  margin: 0;
  padding: 0 4px;
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, #979da6);
}
.dlc-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, #0000001a));
  border-radius: var(--dsw-radius-xl, 20px);
  background: var(--dsw-alias-settings-card-fill, transparent);
}
.dlc-card + .dlc-card { border-top: 0.5px solid var(--dsw-alias-border-l1, #0000000a); }
.dlc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 16px;
}
.dlc-row + .dlc-row { border-top: 0.5px solid var(--dsw-alias-border-l1, #0000000a); }
.dlc-row-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.dlc-row-title {
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #0f1115);
}
.dlc-row-desc {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, #979da6);
}
.dlc-control { flex: none; display: flex; align-items: center; gap: 8px; }
.dlc-switch {
  position: relative;
  flex: none;
  width: 36px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: var(--dsw-alias-border-l4, #00000029);
  cursor: pointer;
  transition: background-color 120ms ease;
}
.dlc-switch:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #4176e6);
  outline-offset: 2px;
}
.dlc-switch[aria-checked="true"] {
  background: var(--dsw-alias-state-business-primary, #4176e6);
}
.dlc-switch:disabled { opacity: 0.45; cursor: default; }
.dlc-switch .dlc-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--dsw-alias-switch-thumb, #ffffff);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
  transition: transform 120ms ease;
}
.dlc-switch[aria-checked="true"] .dlc-knob { transform: translateX(16px); }
.dlc-input {
  box-sizing: border-box;
  width: 128px;
  padding: 4px 8px;
  border: 0.5px solid var(--dsw-alias-border-l3, #0000001f);
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-base, #ffffff);
  color: var(--dsw-alias-label-primary, #0f1115);
  font: inherit;
  text-align: right;
 }
.dlc-input:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #4176e6);
  outline-offset: 1px;
}
.dlc-input:disabled { opacity: 0.55; }
.dlc-input[aria-invalid="true"] { border-color: var(--dsw-alias-state-error-primary, #ec1313); }
.dlc-error,
.dlc-notice {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
}
.dlc-error { color: var(--dsw-alias-state-error-primary, #ec1313); }
.dlc-notice { color: var(--dsw-alias-state-warn-label, #b45309); }
.dlc-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 16px;
}
.dlc-item + .dlc-item { border-top: 0.5px solid var(--dsw-alias-border-l1, #0000000a); }
.dlc-session {
  min-width: 0;
  overflow: hidden;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, #61666b);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dlc-btn {
  flex: none;
  min-height: 26px;
  padding: 3px 10px;
  border: 0.5px solid var(--dsw-alias-border-l3, #0000001f);
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, #61666b);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.dlc-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #4176e6);
  outline-offset: 1px;
}
.dlc-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, #2631480f);
  color: var(--dsw-alias-label-primary, #0f1115);
}
.dlc-btn:disabled { opacity: 0.45; cursor: default; }
.dlc-btn.danger { color: var(--dsw-alias-state-error-primary, #ec1313); }
.dlc-empty {
  margin: 0;
  padding: 12px 16px;
  color: var(--dsw-alias-label-tertiary, #979da6);
}
.dlc-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  border-top: 0.5px solid var(--dsw-alias-border-l1, #0000000a);
  color: var(--dsw-alias-label-tertiary, #979da6);
  font-size: 12px;
  line-height: 18px;
}
`

    // ------------------------------------------------------------------ routes
    function errorMessage(error) {
      if (error && typeof error.message === 'string' && error.message !== '') return error.message
      return String(error)
    }

    function api(endpoint, body) {
      return fetch(`api/${NS}/${endpoint}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body === undefined ? {} : body),
      }).then(async (response) => {
        let payload = null
        try { payload = await response.json() } catch { /* non-JSON response */ }
        if (!response.ok || payload === null || payload.ok !== true) {
          const message = payload && payload.error && typeof payload.error.message === 'string'
            ? payload.error.message
            : `HTTP ${response.status}`
          throw new Error(message)
        }
        return payload.value
      })
    }

    /**
     * Shared bound-session state for the header toggle and the settings list.
     * No push channel exists between the browser and the host service, so the
     * state converges on focus, on becoming visible, on a slow visible-tab
     * poll, and after every write this page makes.
     */
    function useBoundState() {
      const [state, setState] = useState({ status: 'loading', value: undefined, error: undefined })
      const seq = useRef(0)

      const load = useCallback(async () => {
        const mine = ++seq.current
        try {
          const value = await api('state', {})
          if (seq.current === mine) setState({ status: 'ready', value, error: undefined })
        } catch (error) {
          if (seq.current !== mine) return
          setState(previous => previous.value === undefined
            ? { status: 'error', value: undefined, error: errorMessage(error) }
            : { status: 'ready', value: previous.value, error: errorMessage(error) })
        }
      }, [])

      const replace = useCallback((value) => {
        seq.current += 1
        setState({ status: 'ready', value, error: undefined })
      }, [])

      useEffect(() => {
        let alive = true
        const safeLoad = () => { if (alive) void load() }
        safeLoad()
        const onVisibility = () => { if (!document.hidden) safeLoad() }
        window.addEventListener('focus', safeLoad)
        document.addEventListener('visibilitychange', onVisibility)
        const timer = window.setInterval(safeLoad, 8000)
        return () => {
          alive = false
          window.removeEventListener('focus', safeLoad)
          document.removeEventListener('visibilitychange', onVisibility)
          window.clearInterval(timer)
        }
      }, [load])

      return { state, load, replace }
    }

    // ------------------------------------------------------------------ header
    function ClockIcon(props) {
      const size = typeof props.size === 'number' ? props.size : 14
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false',
      },
        h('circle', { cx: 12, cy: 12, r: 9 }),
        h('path', { d: 'M12 7.2v5l3.2 1.9' }),
      )
    }

    function HeaderToggle(props) {
      const sessionId = props.sessionId
      const t = props.t
      const { state, load, replace } = useBoundState()
      const [busy, setBusy] = useState(false)
      const [failure, setFailure] = useState(undefined)

      const value = state.value
      const bound = value !== undefined && value !== null
        ? Array.isArray(value.boundSessionIds) && typeof sessionId === 'string' && value.boundSessionIds.includes(sessionId)
        : undefined
      const globallyEnabled = value !== undefined && value !== null
        ? !(value.settings && value.settings.enabled === false)
        : true

      let title
      if (bound === undefined) {
        title = state.error !== undefined
          ? t('header.loadFailed', { message: state.error })
          : t('header.loading')
      } else if (bound) {
        title = failure !== undefined ? failure : (globallyEnabled ? t('header.hintOn') : t('header.hintOnDisabled'))
      } else {
        title = failure !== undefined ? failure : (globallyEnabled ? t('header.hintOff') : t('header.hintOffDisabled'))
      }

      const onClick = async () => {
        if (busy) return
        setFailure(undefined)
        if (bound === undefined) { setBusy(true); try { await load() } finally { setBusy(false) } return }
        if (!sessionId) return
        setBusy(true)
        try {
          const next = await api(bound ? 'unbind' : 'bind', { sessionId })
          replace(next)
        } catch (error) {
          setFailure(t('header.saveFailed', { message: errorMessage(error) }))
        } finally {
          setBusy(false)
        }
      }

      const ariaLabel = bound === true ? t('header.pressed') : bound === false ? t('header.unpressed') : t('header.loading')
      const buttonProps = {
        type: 'button',
        className: 'dlc-header',
        disabled: busy || !sessionId,
        title,
        'aria-label': ariaLabel,
        'aria-pressed': bound === undefined ? undefined : bound,
        'data-active': bound === true ? '1' : undefined,
        'data-warn': bound !== undefined && !globallyEnabled ? '1' : undefined,
        onClick,
      }
      return h('button', buttonProps,
        h('span', { className: 'dlc-icon' }, h(ClockIcon, { size: 14 })),
        h('span', { className: 'dlc-label' }, t('header.label')),
        h('span', { className: 'dlc-state', 'aria-hidden': 'true' }),
      )
    }

    // ------------------------------------------------------------------ settings primitives
    function useFormSnapshot(form) {
      const [snapshot, setSnapshot] = useState(() => form.getSnapshot())
      useEffect(() => {
        let alive = true
        setSnapshot(form.getSnapshot())
        const off = form.subscribe(() => { if (alive) setSnapshot(form.getSnapshot()) })
        return () => { alive = false; off() }
      }, [form])
      return snapshot
    }

    function ToggleRow(props) {
      const { title, description, checked, disabled, pending, onToggle, t } = props
      return h('div', { className: 'dlc-row' },
        h('div', { className: 'dlc-row-text' },
          h('span', { className: 'dlc-row-title' }, title),
          h('span', { className: 'dlc-row-desc' }, description),
        ),
        h('button', {
          type: 'button',
          role: 'switch',
          className: 'dlc-switch',
          'aria-checked': checked === true,
          'aria-label': title,
          disabled: !!disabled || !!pending,
          'aria-busy': pending ? true : undefined,
          onClick: onToggle,
        }, h('span', { className: 'dlc-knob', 'aria-hidden': 'true' })),
      )
    }

    function NumberRow(props) {
      const { title, description, value, min, max, step, integer, disabled, pending, invalidText, onCommit, t } = props
      const [draft, setDraft] = useState(() => String(value))
      const [focused, setFocused] = useState(false)
      const [invalid, setInvalid] = useState(false)

      useEffect(() => {
        if (!focused) { setDraft(String(value)); setInvalid(false) }
      }, [value, focused])

      const parse = (text) => {
        const trimmed = String(text).trim()
        if (trimmed === '') return undefined
        const number = Number(trimmed)
        if (!Number.isFinite(number)) return undefined
        if (integer && !Number.isInteger(number)) return undefined
        if (max !== undefined && number > max) return undefined
        if (min !== undefined && number < min) return undefined
        return number
      }

      const commit = () => {
        const parsed = parse(draft)
        if (parsed === undefined) {
          setInvalid(true)
          return false
        }
        setInvalid(false)
        if (parsed === value) return true
        return onCommit(parsed)
      }

      return h('div', { className: 'dlc-row' },
        h('div', { className: 'dlc-row-text' },
          h('span', { className: 'dlc-row-title' }, title),
          h('span', { className: 'dlc-row-desc' }, invalid ? invalidText : description),
        ),
        h('div', { className: 'dlc-control' },
          h('input', {
            className: 'dlc-input',
            type: 'text',
            inputMode: integer ? 'numeric' : 'decimal',
            value: draft,
            'aria-label': title,
            'aria-invalid': invalid ? true : undefined,
            disabled: !!disabled || !!pending,
            onFocus: () => setFocused(true),
            onChange: (event) => { setDraft(event.target.value); if (invalid) setInvalid(false) },
            onBlur: () => { setFocused(false); void commit() },
            onKeyDown: (event) => {
              if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
              if (event.key === 'Escape') { setDraft(String(value)); setInvalid(false); event.currentTarget.blur() }
            },
          }),
        ),
      )
    }

    // ------------------------------------------------------------------ settings section
    function SettingsSection(props) {
      const { form, t } = props
      const snapshot = useFormSnapshot(form)
      const { state, load, replace } = useBoundState()
      const [pendingField, setPendingField] = useState(undefined)
      const [formError, setFormError] = useState(undefined)
      const [actionError, setActionError] = useState(undefined)
      const [busyAction, setBusyAction] = useState(undefined)
      const [confirmClear, setConfirmClear] = useState(false)
      const confirmTimer = useRef(undefined)

      useEffect(() => () => { if (confirmTimer.current !== undefined) window.clearTimeout(confirmTimer.current) }, [])

      const ready = snapshot.status === 'ready'
      const writable = ready && snapshot.writable !== false
      const values = snapshot.value && typeof snapshot.value === 'object' ? snapshot.value : {}

      const writeField = async (field, value) => {
        if (!writable) return false
        setFormError(undefined)
        setPendingField(field)
        try {
          const accepted = await form.set(field, value)
          if (!accepted) setFormError(t('settings.saveFailed'))
          return accepted === true
        } catch (error) {
          setFormError(t('settings.saveFailed') + ' ' + errorMessage(error))
          return false
        } finally {
          setPendingField(undefined)
        }
      }

      const toggle = (field) => { void writeField(field, !(values[field] === true)) }

      const bound = state.value && Array.isArray(state.value.boundSessionIds) ? state.value.boundSessionIds : undefined

      const removeSession = async (id) => {
        if (busyAction !== undefined) return
        setActionError(undefined)
        setBusyAction(`remove:${id}`)
        try {
          replace(await api('unbind', { sessionId: id }))
        } catch (error) {
          setActionError(t('settings.bound.actionFailed', { message: errorMessage(error) }))
        } finally {
          setBusyAction(undefined)
        }
      }

      const armClear = () => {
        if (confirmClear) {
          window.clearTimeout(confirmTimer.current)
          confirmTimer.current = undefined
          setConfirmClear(false)
          void clearAll()
          return
        }
        setConfirmClear(true)
        confirmTimer.current = window.setTimeout(() => {
          confirmTimer.current = undefined
          setConfirmClear(false)
        }, 3000)
      }

      const clearAll = async () => {
        if (busyAction !== undefined) return
        setActionError(undefined)
        setBusyAction('clear')
        try {
          replace(await api('clear', {}))
        } catch (error) {
          setActionError(t('settings.bound.actionFailed', { message: errorMessage(error) }))
        } finally {
          setBusyAction(undefined)
        }
      }

      const group = (titleKey, children) => h('section', { className: 'dlc-group' },
        h('h3', { className: 'dlc-group-title' }, t(titleKey)),
        h('div', { className: 'dlc-card' }, children),
      )

      const switchDisabled = !writable || pendingField !== undefined

      const availability = snapshot.status === 'loading'
        ? h('p', { className: 'dlc-notice' }, t('settings.notReady'))
        : snapshot.status === 'unavailable'
          ? h('p', { className: 'dlc-notice' }, t('settings.unavailable'))
          : snapshot.status === 'ready' && snapshot.writable === false
            ? h('p', { className: 'dlc-notice' }, t('settings.unavailable'))
            : null

      const boundError = state.error !== undefined && (state.status === 'error' || bound === undefined)

      return h('div', { className: 'dlc-section' },
        h('p', { className: 'dlc-intro' }, t('settings.intro')),
        availability,
        formError !== undefined && h('p', { className: 'dlc-error', role: 'alert' }, formError),

        group('settings.group.general',
          h(ToggleRow, {
            t, title: t('settings.enabled.title'), description: t('settings.enabled.desc'),
            checked: values.enabled === true, disabled: switchDisabled, pending: pendingField === 'enabled',
            onToggle: () => toggle('enabled'),
          }),
          h(ToggleRow, {
            t, title: t('settings.strip.title'), description: t('settings.strip.desc'),
            checked: values.stripCacheHints === true, disabled: switchDisabled, pending: pendingField === 'stripCacheHints',
            onToggle: () => toggle('stripCacheHints'),
          }),
          h(ToggleRow, {
            t, title: t('settings.skip.title'), description: t('settings.skip.desc'),
            checked: values.skipAuxiliary === true, disabled: switchDisabled, pending: pendingField === 'skipAuxiliary',
            onToggle: () => toggle('skipAuxiliary'),
          }),
        ),

        group('settings.group.trigger',
          h(NumberRow, {
            t, title: t('settings.minChars.title'), description: t('settings.minChars.desc'),
            value: typeof values.minContextChars === 'number' ? values.minContextChars : 12000,
            min: 0, integer: true, invalidText: t('settings.minChars.invalid'),
            disabled: !writable, pending: pendingField === 'minContextChars',
            onCommit: (next) => writeField('minContextChars', next),
          }),
          h(NumberRow, {
            t, title: t('settings.probability.title'), description: t('settings.probability.desc'),
            value: typeof values.probability === 'number' ? values.probability : 0.65,
            min: 0, max: 1, step: 0.01, integer: false, invalidText: t('settings.probability.invalid'),
            disabled: !writable, pending: pendingField === 'probability',
            onCommit: (next) => writeField('probability', next),
          }),
        ),

        h('section', { className: 'dlc-group' },
          h('h3', { className: 'dlc-group-title' }, t('settings.group.bound')),
          h('p', { className: 'dlc-row-desc', style: { padding: '0 4px' } }, t('settings.bound.desc')),
          h('div', { className: 'dlc-card' },
            state.status === 'loading' && bound === undefined && h('p', { className: 'dlc-empty' }, t('settings.loading')),
            boundError && h('div', { className: 'dlc-item' },
              h('p', { className: 'dlc-error', role: 'alert' }, t('settings.loadFailed', { message: state.error })),
              h('button', {
                type: 'button', className: 'dlc-btn', onClick: () => { void load() },
              }, t('settings.retry')),
            ),
            bound !== undefined && bound.length === 0 && h('p', { className: 'dlc-empty' }, t('settings.bound.empty')),
            bound !== undefined && bound.map(id => h('div', { className: 'dlc-item', key: id },
              h('span', { className: 'dlc-session', title: id }, id),
              h('button', {
                type: 'button', className: 'dlc-btn danger',
                disabled: busyAction !== undefined,
                'aria-label': t('settings.bound.removeAria', { id }),
                onClick: () => { void removeSession(id) },
              }, t('settings.bound.remove')),
            )),
            bound !== undefined && bound.length > 0 && h('div', { className: 'dlc-footer' },
              h('span', null, t('settings.bound.count', { count: bound.length })),
              h('button', {
                type: 'button',
                className: 'dlc-btn' + (confirmClear ? ' danger' : ''),
                disabled: busyAction !== undefined,
                'aria-label': t('settings.bound.clearAria'),
                onClick: armClear,
              }, t(confirmClear ? 'settings.bound.clearConfirm' : 'settings.bound.clear')),
            ),
            actionError !== undefined && h('div', { className: 'dlc-footer' },
              h('p', { className: 'dlc-error', role: 'alert' }, actionError),
            ),
          ),
        ),
      )
    }

    function SettingsIcon(props) {
      return h(ClockIcon, { size: typeof props.size === 'number' ? props.size : 16 })
    }

    // ------------------------------------------------------------------ apply
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), `${NS}: dictionaries`)

      ctx.effect(() => {
        const element = document.createElement('style')
        element.setAttribute('data-plugin', NS)
        element.textContent = CSS
        document.head.appendChild(element)
        return () => { element.remove() }
      }, `${NS}: stylesheet`)

      const t = ctx.locale.bind(NS)

      // Session-level toggle in the conversation header.
      ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
        name: 'conversation.session.header.actions',
        id: 'live-clock',
        order: 30,
        locale: NS,
      }, HeaderToggle))

      // Settings page + navigation icon, only while the host actually serves
      // our settings namespace.
      ctx.inject(['configForms'], (scope) => {
        scope.effect(() => scope.configForms.whileServed([NS], () => {
          const form = scope.configForms.get(NS)
          const offSection = scope.slots.inject('settings.section', () => scope.slots.register({
            name: 'settings.section',
            id: NS,
            order: 40,
            label: () => t('nav'),
            locale: NS,
            inject: () => ({ form }),
          }, SettingsSection))
          const offIcon = scope.slots.inject('settings.section.icon', () => scope.slots.register({
            name: 'settings.section.icon',
            id: NS,
            order: 40,
            label: () => t('nav'),
          }, SettingsIcon))
          return () => {
            try { offSection() } catch { /* already disposed */ }
            try { offIcon() } catch { /* already disposed */ }
          }
        }), `${NS}: settings page`)
      })
    }

    return { name: NS, inject: ['slots', 'locale'], apply }
  },
})

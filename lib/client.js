window.__ModuleLoader__.load({
  id: 'dsh-desktop-restart',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const API = '/api-desktop-restart'
    const AUTOSTART_API = '/api-desktop-autostart'
    const CONFIRM_WINDOW_MS = 5000
    const ERROR_WINDOW_MS = 6000
    const RESTART_DELAY_MS = 1500
    const FOOTER_SLOT = 'sidebar.footer.action'
    const GENERAL_SLOT = 'settings.general.item'

    const TEXT = {
      zh: {
        label: '重启',
        title: '重启桌面客户端',
        armed: '再次点击确认重启',
        armedActive: '有任务运行，确认重启？',
        restarting: '正在重启…',
        retry: '重试',
        failed: '重启失败',
        hint: '应用会完全退出并重新启动，会话记录会保留。',
        hintActive: '应用会完全退出并重新启动；正在运行的任务会被中断，会话记录会保留。',
        hintRemote: '应用会完全退出并重新启动。重启后本页面会断开且地址可能变化，请从桌面客户端窗口继续；会话记录保留。',
        hintRemoteActive: '应用会完全退出并重新启动；正在运行的任务会被中断。重启后本页面会断开且地址可能变化；会话记录保留。',
        unsupported: '当前 Host 不支持重启（仅桌面客户端）。',
        pending: '重启已在进行中。',
        clickAgain: '再点一次确认',
        autostartTitle: '开机自启',
        autostartDesc: '登录 Windows 后自动启动 DeepSeek Harness 桌面客户端。',
        autostartStaleDesc: '已启用，但注册表项指向其他路径；切换一次会修正为当前安装路径。',
        autostartOn: '已启用',
        autostartOff: '已关闭',
        autostartFailed: '切换失败',
        autostartBusy: '正在切换…',
        autostartSilentTitle: '静默启动',
        autostartSilentDesc: '开机自启时不显示主窗口，直接进入系统托盘；点击托盘图标可打开窗口。',
        autostartSilentDescOff: '开启开机自启后生效：启动时不显示主窗口，直接进入系统托盘。',
      },
      en: {
        label: 'Restart',
        title: 'Restart the desktop client',
        armed: 'Click again to restart',
        armedActive: 'Tasks are running — restart?',
        restarting: 'Restarting…',
        retry: 'Retry',
        failed: 'Restart failed',
        hint: 'The app quits completely and starts again; sessions stay on disk.',
        hintActive: 'The app quits completely and starts again. Running tasks are interrupted; sessions stay on disk.',
        hintRemote: 'The app quits completely and starts again. This page will disconnect and the address may change; continue from the desktop window. Sessions stay on disk.',
        hintRemoteActive: 'The app quits completely and starts again. Running tasks are interrupted; this page will disconnect and the address may change. Sessions stay on disk.',
        unsupported: 'This Host cannot restart itself (desktop client only).',
        pending: 'A restart is already in progress.',
        clickAgain: 'Click again to confirm',
        autostartTitle: 'Start on sign-in',
        autostartDesc: 'Launch the DeepSeek Harness desktop client when you sign in to Windows.',
        autostartStaleDesc: 'Enabled, but the stored entry points at another path; toggling once rewrites it to the current install path.',
        autostartOn: 'Enabled',
        autostartOff: 'Disabled',
        autostartFailed: 'Could not change start on sign-in',
        autostartBusy: 'Changing…',
        autostartSilentTitle: 'Silent start on sign-in',
        autostartSilentDesc: 'Start in the system tray without showing the main window on sign-in; click the tray icon to open it.',
        autostartSilentDescOff: 'Takes effect once start on sign-in is enabled: no main window is shown at launch; the app stays in the system tray.',
      },
    }

    function currentLanguage() {
      try {
        const lang = (document.documentElement.getAttribute('lang') || navigator.language || '').toLowerCase()
        return lang.startsWith('zh') ? 'zh' : 'en'
      } catch {
        return 'en'
      }
    }

    function copy() {
      return TEXT[currentLanguage()]
    }

    /** The desktop shell marks every document it loads; a browser page has no mark. */
    function isDesktopShell() {
      try {
        return Boolean(document.documentElement.dataset.platform)
      } catch {
        return false
      }
    }

    const ROW_STYLE = {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 24,
      padding: '16px 0',
      borderBottom: '0.5px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.24))',
    }
    const ROW_TITLE_STYLE = { fontSize: 14, lineHeight: '20px', color: 'var(--dsw-alias-label-primary, inherit)' }
    const ROW_DESC_STYLE = { marginTop: 4, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary, rgba(127,127,127,0.9))' }
    const ROW_ERROR_STYLE = { marginTop: 4, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-danger, #d44)' }

    function AutostartSetting() {
      const t = copy()
      const [state, setState] = useState({ supported: true, enabled: false, matches: false, silent: false })
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')

      const applyPayload = (payload) => {
        if (payload === null || payload.supported !== true) {
          setState({ supported: false, enabled: false, matches: false, silent: false })
          return
        }
        setState({
          supported: true,
          enabled: Boolean(payload.enabled),
          matches: Boolean(payload.matches),
          silent: Boolean(payload.silent),
        })
      }

      useEffect(() => {
        let alive = true
        const load = async () => {
          try {
            const response = await fetch(AUTOSTART_API, { headers: { accept: 'application/json' } })
            const payload = await response.json().catch(() => null)
            if (alive) applyPayload(payload)
          } catch {
            // Leave the row hidden while the Host cannot answer.
          }
        }
        void load()
        return () => { alive = false }
      }, [])

      if (state.supported === false) return null

      const active = state.enabled && state.matches
      const toggle = async () => {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          const desired = !active
          const response = await fetch(AUTOSTART_API, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ enabled: desired }),
          })
          const payload = await response.json().catch(() => null)
          if (!response.ok || payload === null || payload.ok !== true) {
            const detail = payload && (payload.message || payload.error) ? String(payload.message || payload.error) : 'autostart failed'
            throw new Error(detail)
          }
          applyPayload(payload)
        } catch (failure) {
          setError(String(failure && failure.message ? failure.message : failure))
        } finally {
          setBusy(false)
        }
      }

      const toggleSilent = async () => {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          const response = await fetch(AUTOSTART_API, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ silent: !state.silent }),
          })
          const payload = await response.json().catch(() => null)
          if (!response.ok || payload === null || payload.ok !== true) {
            const detail = payload && (payload.message || payload.error) ? String(payload.message || payload.error) : 'autostart failed'
            throw new Error(detail)
          }
          applyPayload(payload)
        } catch (failure) {
          setError(String(failure && failure.message ? failure.message : failure))
        } finally {
          setBusy(false)
        }
      }

      const description = state.enabled && !state.matches ? t.autostartStaleDesc : t.autostartDesc
      const status = busy ? t.autostartBusy : (active ? t.autostartOn : t.autostartOff)
      const silentDescription = state.enabled ? t.autostartSilentDesc : t.autostartSilentDescOff
      const silentStatus = state.silent ? t.autostartOn : t.autostartOff

      const switchButton = (checked, label, title, onToggle) => h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked,
        'aria-label': label,
        disabled: busy,
        title,
        onClick: () => { void onToggle() },
        style: {
          position: 'relative',
          width: 34,
          height: 20,
          padding: 0,
          border: 0,
          borderRadius: 10,
          cursor: busy ? 'progress' : 'pointer',
          background: checked
            ? 'var(--dsw-alias-label-primary, #333)'
            : 'var(--dsw-alias-border-l2, rgba(127,127,127,0.4))',
          opacity: busy ? 0.6 : 1,
          transition: 'background 120ms ease',
        },
      }, h('span', {
        'aria-hidden': 'true',
        style: {
          position: 'absolute',
          top: 2,
          left: checked ? 16 : 2,
          width: 16,
          height: 16,
          borderRadius: 8,
          background: 'var(--dsw-alias-bg-primary, #fff)',
          transition: 'left 120ms ease',
        },
      }))

      const valueStyle = { fontSize: 12, color: 'var(--dsw-alias-label-secondary, rgba(127,127,127,0.9))' }
      const controlsStyle = { display: 'flex', alignItems: 'center', gap: 10, flex: '0 0 auto' }
      const textStyle = { minWidth: 0 }

      return h(React.Fragment, null,
        h('div', { style: ROW_STYLE },
          h('div', { style: textStyle },
            h('div', { style: ROW_TITLE_STYLE }, t.autostartTitle),
            h('div', { style: ROW_DESC_STYLE }, description),
            error !== '' ? h('div', { role: 'alert', style: ROW_ERROR_STYLE }, t.autostartFailed + ': ' + error) : null),
          h('div', { style: controlsStyle },
            h('span', { style: valueStyle }, status),
            switchButton(active, t.autostartTitle, description, toggle))),
        h('div', { style: ROW_STYLE },
          h('div', { style: textStyle },
            h('div', { style: ROW_TITLE_STYLE }, t.autostartSilentTitle),
            h('div', { style: ROW_DESC_STYLE }, silentDescription)),
          h('div', { style: controlsStyle },
            h('span', { style: valueStyle }, silentStatus),
            switchButton(state.silent, t.autostartSilentTitle, silentDescription, toggleSilent))))

    }

    function RestartAction(owner) {
      const t = copy()
      const wide = Boolean(owner && owner.wide)
      const remote = !isDesktopShell()
      const [phase, setPhase] = useState('idle')
      const [activeTasks, setActiveTasks] = useState(false)
      const [error, setError] = useState('')
      const confirmTimer = useRef(null)
      const errorTimer = useRef(null)

      const clearConfirm = () => {
        if (confirmTimer.current !== null) { clearTimeout(confirmTimer.current); confirmTimer.current = null }
      }
      const clearError = () => {
        if (errorTimer.current !== null) { clearTimeout(errorTimer.current); errorTimer.current = null }
      }
      const fail = (message) => {
        clearConfirm()
        clearError()
        setPhase('error')
        setError(message)
        errorTimer.current = setTimeout(() => {
          errorTimer.current = null
          setPhase((current) => (current === 'error' ? 'idle' : current))
          setError('')
        }, ERROR_WINDOW_MS)
      }

      useEffect(() => () => { clearConfirm(); clearError() }, [])

      const disarm = () => {
        clearConfirm()
        setPhase((current) => (current === 'armed' ? 'idle' : current))
      }

      const restart = async () => {
        clearConfirm()
        setPhase('restarting')
        setError('')
        try {
          const response = await fetch(API, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ delayMs: RESTART_DELAY_MS }),
          })
          const payload = await response.json().catch(() => null)
          if (!response.ok || payload === null || payload.ok !== true) {
            const detail = payload && (payload.message || payload.error) ? String(payload.message || payload.error) : 'restart failed'
            throw new Error(detail)
          }
        } catch (failure) {
          fail(String(failure && failure.message ? failure.message : failure))
        }
      }

      const arm = async () => {
        if (phase === 'restarting' || phase === 'error') return
        if (phase === 'armed') { await restart(); return }
        setPhase('armed')
        setError('')
        clearConfirm()
        confirmTimer.current = setTimeout(() => {
          confirmTimer.current = null
          setPhase((current) => (current === 'armed' ? 'idle' : current))
        }, CONFIRM_WINDOW_MS)
        try {
          const response = await fetch(API, { headers: { accept: 'application/json' } })
          const payload = await response.json().catch(() => null)
          if (payload === null) return
          if (payload.desktop !== true) { fail(t.unsupported); return }
          setActiveTasks(Boolean(payload.activeTasks))
        } catch {
          // The confirmation still works without the task hint.
        }
      }

      const label = phase === 'restarting'
        ? t.restarting
        : phase === 'armed'
          ? (activeTasks ? t.armedActive : t.armed)
          : phase === 'error'
            ? t.retry
            : t.label
      const title = phase === 'error'
        ? t.failed + ': ' + error
        : phase === 'armed'
          ? (remote ? (activeTasks ? t.hintRemoteActive : t.hintRemote) : (activeTasks ? t.hintActive : t.hint))
          : phase === 'restarting'
            ? (remote ? t.hintRemote : t.hint)
            : t.title

      const baseStyle = {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        minWidth: 0,
        maxWidth: '100%',
        border: 0,
        padding: wide ? '5px 9px' : 8,
        borderRadius: 6,
        background: 'transparent',
        color: 'var(--dsw-alias-label-primary, inherit)',
        cursor: phase === 'restarting' ? 'progress' : 'pointer',
        fontSize: 12,
        lineHeight: 1.2,
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        textOverflow: 'ellipsis',
        opacity: phase === 'restarting' ? 0.7 : 0.85,
      }
      const armedStyle = phase === 'armed'
        ? { background: 'var(--dsw-alias-bg-danger, rgba(224, 62, 62, 0.14))', opacity: 1 }
        : phase === 'error'
          ? { color: 'var(--dsw-alias-label-danger, #d44)', opacity: 1 }
          : {}

      return h('button', {
        type: 'button',
        title,
        'aria-label': phase === 'armed' ? t.clickAgain : t.title,
        'aria-live': 'polite',
        disabled: phase === 'restarting',
        style: { ...baseStyle, ...armedStyle },
        onMouseEnter: (event) => {
          if (phase === 'idle') event.currentTarget.style.background = 'var(--dsw-alias-interactive-bg, rgba(127,127,127,0.14))'
        },
        onMouseLeave: (event) => {
          if (phase === 'idle') event.currentTarget.style.background = 'transparent'
        },
        onClick: () => { void arm() },
        onKeyDown: (event) => {
          if (event.key === 'Escape') { disarm(); event.stopPropagation() }
        },
      },
      h('svg', {
        width: 15,
        height: 15,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        style: { flex: '0 0 auto' },
      },
      h('path', { d: 'M21 12a9 9 0 1 1-2.64-6.36' }),
      h('path', { d: 'M21 3v6h-6' })),
      wide ? h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, label) : null)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject(FOOTER_SLOT, () => ctx.slots.register({ name: FOOTER_SLOT, id: 'desktop-restart', order: 1 }, RestartAction))
        ctx.slots.inject(GENERAL_SLOT, () => ctx.slots.register({ name: GENERAL_SLOT, id: 'desktop-autostart', order: 40 }, AutostartSetting))
      },
    }
  },
})

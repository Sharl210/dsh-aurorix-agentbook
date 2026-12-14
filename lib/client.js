window.__ModuleLoader__.load({
  id: 'dsh-aurorix-agentbook',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const HEADER = 'conversation.session.header.utilities'
    const OVERLAY = 'shell.overlay'
    const NS = 'aurorixMemory'
    const labels = {
      zh: { title: '记忆库', description: '浏览、搜索和管理记忆', close: '关闭', loading: '正在打开…', unavailable: '面板未能载入', retry: '重试', separate: '在新标签页打开', lang: 'zh' },
      en: { title: 'Memory', description: 'Browse, search and manage memories', close: 'Close', loading: 'Opening…', unavailable: 'Could not load the panel', retry: 'Retry', separate: 'Open in new tab', lang: 'en' },
    }
    const styles = `
      [data-aurorix-entry]{display:inline-flex;align-items:center;gap:6px;min-height:30px;padding:0 8px;border:0;border-radius:8px;color:var(--dsw-alias-label-primary, inherit);background:transparent;font:inherit;font-size:13px;white-space:nowrap;cursor:pointer}
      [data-aurorix-entry]:hover,[data-aurorix-panel] button:hover{background:var(--dsw-alias-interactive-bg-hover)}
      [data-aurorix-entry]:focus-visible,[data-aurorix-panel] button:focus-visible{outline:2px solid var(--dsw-alias-link)}
      [data-aurorix-panel]{position:fixed;inset:0;box-sizing:border-box;pointer-events:auto;margin:auto;padding:0;width:min(540px,100vw - 32px);height:min(680px,100dvh - 40px);max-width:100vw;max-height:100dvh;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-panel,16px);color:var(--dsw-alias-label-primary, inherit);background:var(--dsw-alias-bg-layer-2);overflow:hidden;text-align:start;font:inherit;white-space:normal}
      [data-aurorix-panel]::backdrop{background:var(--dsw-alias-bg-mask-1);pointer-events:auto}
      [data-aurorix-panel]>div{height:100%}
      [data-aurorix-panel] section{position:absolute;inset:0;padding:20px;display:flex;gap:16px;align-items:center;justify-content:center;flex-wrap:wrap}
      [data-aurorix-panel] button,[data-aurorix-panel] a{border:none;background:transparent;color:var(--dsw-alias-link);cursor:pointer;font:inherit;padding:12px 8px}
      @media (max-width:560px),(max-height:470px){[data-aurorix-panel]{width:100vw;height:100dvh;border:0;border-radius:0}}
      @media (max-width:480px){[data-aurorix-entry] span{display:none}[data-aurorix-entry]{min-width:36px;min-height:36px;justify-content:center}}
    `

    function BookIcon({ size = 16 }) {
      return h('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M4 5.5A1.5 1.5 0 0 1 5.5 4H10a2 2 0 0 1 2 2v14a1.5 1.5 0 0 0-1.5-1.5H5.5A1.5 1.5 0 0 1 4 17V5.5Z' }),
        h('path', { d: 'M20 5.5A1.5 1.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2v14a1.5 1.5 0 0 1 1.5-1.5h5A1.5 1.5 0 0 0 20 17V5.5Z' }))
    }

    // 原生 dialog 管理焦点与遮罩；局部 ShadowRoot 继承主题变量，隔开宿主样式和表单 ID。
    // 同源模块只含视图代码和本地化标签，不缓存任何记录。关闭即释放本次请求和表单。
    function Panel({ t, close }) {
      const dialog = React.useRef(null)
      const host = React.useRef(null)
      const controls = React.useRef(null)
      const [state, setState] = React.useState('loading')
      const [attempt, setAttempt] = React.useState(0)
      // 打开时确定语言；切换宿主语言不重挂正在填写的面板。
      const [lang] = React.useState(() => t('lang'))
      React.useLayoutEffect(() => {
        const node = dialog.current
        node.showModal()
        return () => node.close()
      }, [])
      React.useEffect(() => {
        const root = host.current.shadowRoot || host.current.attachShadow({ mode: 'open' })
        let disposed = false
        // 同一模块和独立地址共享视图，插件只在首次打开时加载。
        import('/aurorix/panel.js?lang=' + lang + (attempt ? '&retry=' + attempt : '')).then(({ mount }) => {
          if (disposed) return
          controls.current = mount(root, close)
          setState('ready')
        }).catch(() => {
          if (!disposed) { root.replaceChildren(); setState('failed') }
        })
        return () => {
          disposed = true
          controls.current?.dispose()
          controls.current = null
          root.replaceChildren()
        }
      }, [lang, close, attempt])
      const dismiss = () => controls.current ? controls.current.dismiss() : close()
      const escape = (event) => {
        event.preventDefault()
        if (controls.current) controls.current.back()
        else close()
      }
      return h('dialog', {
        ref: dialog, 'data-aurorix-panel': '', 'aria-label': t('title'), 'aria-modal': true,
        onCancel: escape,
        onClick: (event) => { if (event.target === dialog.current) dismiss() },
        onKeyDown: (event) => { event.stopPropagation(); if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) escape(event) },
      }, h('div', { ref: host }), state === 'ready' ? null : h('section', { role: 'status' },
        state === 'loading' ? t('loading') : h(React.Fragment, null, t('unavailable'),
          h('button', { type: 'button', onClick: () => { setState('loading'); setAttempt((n) => n + 1) } }, t('retry')),
          h('a', { href: '/aurorix/?lang=' + lang, rel: 'noopener noreferrer', target: '_blank' }, t('separate'))),
        h('button', { type: 'button', onClick: dismiss }, t('close'))))
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, labels), 'aurorix: labels')
      const t = ctx.locale.bind(NS)
      const listeners = new Set()
      let opened = false
      const setOpen = (next) => {
        opened = next
        for (const listener of listeners) listener()
      }
      const open = () => setOpen(true)
      const close = () => setOpen(false)
      const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener) }
      const useOpened = () => React.useSyncExternalStore(subscribe, () => opened)
      function MemoryEntry() {
        return h('button', { type: 'button', 'data-aurorix-entry': '', title: t('title'), 'aria-label': t('title'),
          'aria-haspopup': 'dialog', 'aria-expanded': useOpened(), onClick: open }, h(BookIcon), h('span', null, t('title')))
      }
      function MemoryOverlay() {
        return h(React.Fragment, null, h('style', null, styles), useOpened() ? h(Panel, { t, close }) : null)
      }
      ctx.effect(() => ctx.slots.inject(OVERLAY, () => ctx.slots.register({
        name: OVERLAY, id: 'aurorix-memory-panel', order: 20, locale: NS,
      }, MemoryOverlay)), 'aurorix: shared panel')
      ctx.effect(() => ctx.slots.inject(HEADER, () => ctx.slots.register({
        name: HEADER, id: 'aurorix-memory', order: 20, locale: NS,
      }, MemoryEntry)), 'aurorix: header entry')
      // ＋和 / 共用客户端命令菜单。不能覆盖已有 /memory 的宿主回执和参数。
      ctx.inject(['commandUi'], (scope) => {
        scope.effect(() => scope.commandUi.register({
          name: 'agentbook', label: () => t('title'), description: () => t('description'), icon: BookIcon,
          available: () => true, ui: { kind: 'action', run: open },
        }), 'aurorix: composer action')
      })
    }
    return { apply, inject: ['slots', 'locale'] }
  },
})

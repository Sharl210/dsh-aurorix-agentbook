// 记忆库插件：把 abook 的分层记忆与凭据保险箱放到 dsh-go 的原生界面里。
// 宿主半侧，跑在 DSH 引擎里；App 只画清单声明的插槽和这里推的视图。
//
// 三条硬约束（来自此前记忆旁路的教训）：
// - 不是「判断要不要记忆」，而是真的执行 abook，把结果回注。
// - 回调 3 秒内返回；查库、写库、解密单条凭据都放延后结果里。
// - 不在没有点按时做有副作用的事；insert 永远不自动发送。
import { createBackend, PLANES } from './abook.js'
import { attachWeb } from './web.js'
import { attachHost } from './host.js'
import { memoryData, memoryView, splitBody, stripData } from './view.js'
import { planeLabel, words } from './words.js'

export const name = 'dsh-aurorix-agentbook'

const MAX_HITS = 8
const TIMEOUT_MS = 20_000
const COPY_LIMIT = 8000

/**
 * 读插件配置。cordis 的 config 可能是普通对象，也可能是带 get() 的句柄。
 * abookPath / root 留空就让后端自己按库根与 PATH 找，不硬编码路径。
 */
function readSettings(config) {
  const get = (key) => {
    const value = config && config[key]
    return value && typeof value.get === 'function' ? value.get() : value
  }
  return {
    abookPath: String(get('abookPath') || ''),
    root: String(get('root') || ''),
    home: String(get('home') || ''),
    autoInstall: get('autoInstall', true) !== false,
  }
}

export function apply(ctx, config) {
  const settings = readSettings(config)
  const backend = createBackend({
    configured: settings.abookPath || undefined,
    root: settings.root || undefined,
    home: settings.home || undefined,
    autoInstall: settings.autoInstall,
  })
  const w = (locale) => words(locale)

  // 网页版：在 dsh web 里挂一条「记忆库」入口。手机上拿不到 webServer，会自动跳过。
  attachWeb(ctx, { backend, root: settings.root || undefined })

  // 宿主层（提示词注入、工具、斜杠命令）和界面层共用这一个 backend。
  attachHost(ctx, {
    backend,
    config,
    onWrote: () => {
      // 写完之后界面上的条数也要跟上，下次打开面板就是新数字。
      for (const scope of states.keys()) publish()
    },
  })

  /** 一个面板实例的状态：分层计数、召回、保险箱、详情、草稿。只活在内存里。 */
  const emptyState = () => ({
    ok: false,
    total: 0,
    planes: {},
    loadedAt: undefined,
    query: '',
    hits: [],
    searchTotal: 0,
    searching: false,
    searchError: undefined,
    draft: { plane: 'explicit', title: '', body: '', readWhen: '' },
    draftNote: '',
    vault: { items: [], loaded: false, error: undefined, query: '' },
    vaultDraft: { ident: '', purpose: '', body: '' },
    vaultDraftNote: '',
    detail: undefined,
    detailEditing: false,
    detailDraft: { title: '', body: '', readWhen: '', purpose: '' },
  })

  // 详情缓存：abook 每次调用要起子进程（实测 230ms），反复进出同一条记录没必要重读。
  // 写操作后整份清掉，不做细粒度失效——条目少，清干净比算得准更省心。
  const detailCache = new Map()
  const DETAIL_TTL_MS = 30_000
  const DETAIL_CACHE_MAX = 40
  function cacheDetail(id, record) {
    detailCache.set(id, { at: Date.now(), record })
    if (detailCache.size > DETAIL_CACHE_MAX) {
      const oldest = [...detailCache.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (oldest !== undefined) detailCache.delete(oldest[0])
    }
  }
  function cachedDetail(id) {
    const hit = detailCache.get(id)
    if (hit === undefined) return undefined
    if (Date.now() - hit.at > DETAIL_TTL_MS) {
      detailCache.delete(id)
      return undefined
    }
    return hit.record
  }

  /** 按会话各存一份，两个对话不会互相覆盖。 */
  const states = new Map()
  const listeners = new Set()

  const keyOf = (scope) => (typeof scope?.sessionId === 'string' ? scope.sessionId : '-')
  const stateOf = (scope) => {
    const key = keyOf(scope)
    let state = states.get(key)
    if (state === undefined) {
      state = emptyState()
      states.set(key, state)
    }
    return state
  }
  const publish = () => {
    for (const push of listeners) push()
  }
  const update = (scope, patch) => {
    states.set(keyOf(scope), { ...stateOf(scope), ...patch })
    publish()
  }

  /** 读一次分层计数。失败也写进状态，界面要看得到「读不到」而不是空白。 */
  async function refreshCounts(scope) {
    if (backend === undefined) {
      update(scope, { ok: false })
      return
    }
    const result = await backend.context()
    update(scope, result.ok
      ? { ok: true, total: result.total, planes: result.planes ?? {}, hasCredentialPlane: result.hasCredentialPlane }
      : { ok: false })
  }

  /** 读一次保险箱清单。清单只有标识与用途，正文要等用户点开某条才解。 */
  async function refreshVault(scope, query) {
    if (backend === undefined) {
      update(scope, { vault: { items: [], loaded: false, error: 'abook', query: query ?? stateOf(scope).vault.query } })
      return
    }
    const result = await backend.vaultList()
    const prev = stateOf(scope).vault ?? {}
    update(scope, {
      vault: result.ok
        ? { items: result.items, loaded: true, error: undefined, query: query ?? prev.query ?? '' }
        : { items: prev.items ?? [], loaded: false, error: result.reason, query: query ?? prev.query ?? '' },
    })
  }

  async function searchInto(scope, query) {
    if (backend === undefined) return
    update(scope, { searching: true, searchError: undefined, query })
    const result = await backend.search(query, MAX_HITS)
    if (!result.ok) {
      update(scope, { searching: false, hits: [], searchTotal: 0, searchError: result.reason })
      return
    }
    update(scope, {
      searching: false,
      hits: result.items,
      searchTotal: result.total,
      searchError: undefined,
    })
  }

  async function saveInto(scope, draft) {
    if (backend === undefined) return { ok: false, reason: 'abook' }
    const result = await backend.write(draft)
    if (!result.ok) return { ok: false, reason: result.reason }
    const after = await backend.context()
    update(scope, {
      ...(after.ok ? { ok: true, total: after.total, planes: after.planes ?? {}, hasCredentialPlane: after.hasCredentialPlane } : {}),
      draft: { plane: draft.plane, title: '', body: '', readWhen: '' },
      draftNote: `已写入 ${draft.plane}：${draft.title}`,
    })
    return { ok: true, record: result.record }
  }

  /** 打开一条普通记忆：读正文、切到详情页。 */
  async function openMemory(scope, id) {
    if (backend === undefined) return { ok: false, reason: 'abook' }
    const cached = cachedDetail(id)
    const read = cached !== undefined ? { ok: true, record: cached } : await backend.read(id)
    if (!read.ok) return { ok: false, reason: read.reason }
    const record = read.record ?? {}
    if (cached === undefined) cacheDetail(id, record)
    const body = splitBody(record.content)
    update(scope, {
      detail: {
        kind: 'memory',
        id: String(record.id ?? id),
        title: String(record.title ?? ''),
        plane: String(record.plane ?? ''),
        readWhen: String(record.read_when ?? ''),
        updated: record.updated_at === undefined ? '' : formatTime(record.updated_at),
        body: String(record.content ?? ''),
        revision: record.revision,
        blocks: body.blocks,
        shown: body.shown,
        total: body.total,
      },
    })
    return { ok: true }
  }

  /** 打开一条凭据：这时才解密，正文同样进详情页。 */
  async function openVault(scope, ident) {
    if (backend === undefined) return { ok: false, reason: 'abook' }
    const read = await backend.vaultGet(ident)
    if (!read.ok) return { ok: false, reason: read.reason }
    const record = read.record
    const item = (stateOf(scope).vault?.items ?? []).find((x) => x.ident === ident)
    const body = splitBody(record.body)
    update(scope, {
      detail: {
        kind: 'vault',
        id: ident,
        title: record.ident,
        purpose: record.purpose,
        bytes: item === undefined ? Buffer.byteLength(record.body, 'utf8') : item.bytes,
        updated: item === undefined ? '' : item.when,
        verified: item === undefined ? undefined : item.verified,
        body: record.body,
        blocks: body.blocks,
        shown: body.shown,
        total: body.total,
      },
    })
    return { ok: true }
  }

  async function saveVault(scope, draft) {
    if (backend === undefined) return { ok: false, reason: 'abook' }
    const result = await backend.vaultPut(draft)
    if (!result.ok) return { ok: false, reason: result.reason }
    // 写完立刻回读清单：新条目要马上出现在列表里，不能等下次刷新。
    const list = await backend.vaultList()
    update(scope, {
      vaultDraft: { ident: '', purpose: '', body: '' },
      vaultDraftNote: `已存入保险箱：${draft.ident}`,
      vault: list.ok
        ? { items: list.items, loaded: true, error: undefined, query: stateOf(scope).vault?.query ?? '' }
        : { ...(stateOf(scope).vault ?? { query: '' }), loaded: false, error: list.reason },
    })
    return { ok: true }
  }

  const patchOf = (scope, locale) => memoryData(stateOf(scope), { locale })
  const closeDetail = (scope) => update(scope, { detail: undefined })

  ctx.inject(['dshGo'], (ctx) => {
    // 加载时留一行：插件是不是真的被宿主装上了，看日志就能判断，不必猜。
    ctx.logger?.info?.(`dsh-aurorix-agentbook: 记忆库已接入（${backend === undefined ? '未找到 abook' : backend.bin}）`)

    // ── 面板 ──────────────────────────────────────────────────────────
    ctx.dshGo.panel('memory-home', {
      view: (scope, caps) => memoryView(stateOf(scope), caps),
      data: (scope, emit, caps) => {
        const push = () => emit(memoryData(stateOf(scope), caps))
        push()
        listeners.add(push)
        if (stateOf(scope).loadedAt === undefined) {
          update(scope, { loadedAt: Date.now() })
          refreshCounts(scope)
          refreshVault(scope)
        }
        return () => listeners.delete(push)
      },
      actions: {
        recall: (scope, event) => {
          const odd = w(event?.locale)
          const raw = event?.value?.values?.['data.query']
          const query = typeof raw === 'string' ? raw.trim() : ''
          if (query === '') return { toast: odd.noQuery }
          return {
            pending: { label: odd.searching, timeoutMs: TIMEOUT_MS },
            result: async () => {
              await searchInto(scope, query)
              const state = stateOf(scope)
              const patch = patchOf(scope, event?.locale)
              if (state.searchError !== undefined) {
                return { patch, toast: `${odd.searchFailed}：${state.searchError}`.slice(0, 40) }
              }
              return { patch }
            },
          }
        },

        save: (scope, event) => {
          const odd = w(event?.locale)
          const values = event?.value?.values ?? {}
          const text = (path) => (typeof values[path] === 'string' ? values[path] : '')
          const draft = {
            plane: text('data.draft.plane') || 'explicit',
            title: text('data.draft.title').trim(),
            body: text('data.draft.body'),
            readWhen: text('data.draft.readWhen').trim(),
          }
          if (!PLANES.includes(draft.plane)) return { toast: odd.saveFailed }
          if (draft.title === '') return { toast: odd.titleEmpty }
          if (draft.body.trim() === '') return { toast: odd.bodyEmpty }
          return {
            pending: { label: odd.saving, timeoutMs: TIMEOUT_MS },
            result: async () => {
              const result = await saveInto(scope, draft)
              if (!result.ok) {
                return { toast: `${odd.saveFailed}：${result.reason}`.slice(0, 40) }
              }
              // 成功不弹 toast：界面里的状态行已经写了结果，连写两条也不会被节流吞掉。
              return { patch: patchOf(scope, event?.locale) }
            },
          }
        },

        // 详情页 → 编辑态。字段的初值从当前详情页带过去，不用重新读库。
        'detail-edit': (scope) => {
          const current = stateOf(scope)
          const d = current.detail
          if (d === undefined || d === null) return { toast: '没有可编辑的详情' }
          update(scope, {
            detailEditing: true,
            detailDraft: {
              title: String(d.title ?? ''),
              body: String(d.body ?? ''),
              readWhen: String(d.readWhen ?? ''),
              purpose: String(d.purpose ?? ''),
            },
          })
          return { refresh: 'memory-home' }
        },

        'detail-cancel': (scope) => {
          update(scope, { detailEditing: false })
          return { refresh: 'memory-home' }
        },

        // 保存：记忆走 memory update（带 revision 防覆盖），保险箱走 vault put 覆盖写。
        'detail-save': async (scope, event) => {
          const odd = w(event?.locale)
          const current = stateOf(scope)
          const d = current.detail
          if (d === undefined || d === null) return { toast: odd.editFailed + '无详情' }
          const values = event?.value?.values ?? {}
          const field = (path) => (typeof values[path] === 'string' ? values[path] : '')
          const isVault = d.kind === 'vault'

          if (isVault) {
            const purpose = field('data.detailDraft.purpose').trim()
            const body = field('data.detailDraft.body')
            if (body === '') return { toast: odd.editFailed + '正文不能为空' }
            const r = await backend.vaultPut({ ident: String(d.id ?? ''), purpose, body })
            if (!r.ok) return { toast: `${odd.editFailed}${r.reason}`.slice(0, 60) }
            const reopened = await openVault(scope, String(d.id ?? ''))
            update(scope, { detailEditing: false })
            if (!reopened.ok) return { toast: odd.editedOk }
            return { refresh: 'memory-home' }
          }

          const title = field('data.detailDraft.title').trim()
          if (title === '') return { toast: odd.editFailed + '标题不能为空' }
          const r = await backend.update({
            id: String(d.id ?? ''),
            title,
            body: field('data.detailDraft.body'),
            readWhen: field('data.detailDraft.readWhen').trim(),
            revision: d.revision,
          })
          if (!r.ok) return { toast: `${odd.editFailed}${r.reason}`.slice(0, 60) }
          detailCache.clear()
          const reopened = await openMemory(scope, String(d.id ?? ''))
          update(scope, { detailEditing: false })
          if (!reopened.ok) return { toast: odd.editedOk }
          return { refresh: 'memory-home' }
        },

        // 点召回结果的一行：读出正文，切到详情页。
        // 详情页要换掉整棵视图，只能用 refresh；而 refresh 不在延后结果允许的效果里，
        // 所以这里是当场做的：读一条本地记录实测 0.25 秒，3 秒的处理器窗口够用。
        'open-hit': async (scope, event) => {
          const odd = w(event?.locale)
          const id = event?.value?.id
          if (backend === undefined || typeof id !== 'string' || id === '') {
            return { toast: odd.readFailed }
          }
          const result = await openMemory(scope, id)
          if (!result.ok) {
            return { toast: `${odd.readFailed}：${result.reason}`.slice(0, 40) }
          }
          return { refresh: 'memory-home' }
        },

        // 点保险箱的一行：解密这一条并切到详情页。同上，当场做，解密单条实测几毫秒。
        'open-vault': async (scope, event) => {
          const odd = w(event?.locale)
          const ident = event?.value?.ident
          if (backend === undefined || typeof ident !== 'string' || ident === '') {
            return { toast: odd.vaultReadFailed }
          }
          const result = await openVault(scope, ident)
          if (!result.ok) {
            return { toast: `${odd.vaultReadFailed}：${result.reason}`.slice(0, 40) }
          }
          return { refresh: 'memory-home' }
        },

        'vault-filter': (scope, event) => {
          const raw = event?.value?.values?.['data.vaultQuery']
          const query = typeof raw === 'string' ? raw : ''
          const current = stateOf(scope).vault ?? { items: [], loaded: true }
          update(scope, { vault: { ...current, query } })
          return { patch: patchOf(scope, event?.locale) }
        },

        'vault-save': (scope, event) => {
          const odd = w(event?.locale)
          const values = event?.value?.values ?? {}
          const text = (path) => (typeof values[path] === 'string' ? values[path] : '')
          const draft = {
            ident: text('data.vaultDraft.ident').trim(),
            purpose: text('data.vaultDraft.purpose').trim(),
            body: text('data.vaultDraft.body'),
          }
          if (draft.ident === '') return { toast: odd.vaultIdentEmpty }
          if (draft.purpose === '') return { toast: odd.vaultPurposeEmpty }
          if (draft.body.trim() === '') return { toast: odd.bodyEmpty }
          return {
            pending: { label: odd.saving, timeoutMs: TIMEOUT_MS },
            result: async () => {
              const result = await saveVault(scope, draft)
              if (!result.ok) {
                return { toast: `${odd.vaultSaveFailed}：${result.reason}`.slice(0, 40) }
              }
              return { patch: patchOf(scope, event?.locale) }
            },
          }
        },

        'detail-back': (scope, event) => {
          closeDetail(scope)
          return { refresh: 'memory-home' }
        },

        'detail-copy': (scope, event) => {
          const odd = w(event?.locale)
          const detail = stateOf(scope).detail
          if (detail === undefined) return { toast: odd.readFailed }
          const body = String(detail.body ?? '')
          if (body === '') return { toast: odd.bodyEmpty }
          return { copy: body.slice(0, COPY_LIMIT), toast: odd.copied }
        },

        // 重新读库：结构不变，只回写数据。
        reload: (scope, event) => ({
          pending: { label: w(event?.locale).loading, timeoutMs: TIMEOUT_MS },
          result: async () => {
            await refreshCounts(scope)
            await refreshVault(scope)
            return { patch: patchOf(scope, event?.locale) }
          },
        }),
      },
    })

    // ── 状态条：只报条数与层数，最多 24 字 ────────────────────────────
    ctx.dshGo.strip('memory-strip', (scope, emit, caps) => {
      emit(stripData(stateOf(scope), caps?.locale))
      // 第一次显示就是读库的时机：条数不拉一次，状态条永远是「读不到」。
      refreshCounts(scope).then(() => emit(stripData(stateOf(scope), caps?.locale)))
      if (backend === undefined) return () => {}
      const timer = setInterval(() => {
        refreshCounts(scope).then(() => emit(stripData(stateOf(scope), caps?.locale)))
      }, 60_000)
      // 取消函数必须真的停掉自己的定时器，不能共用外层变量。
      return () => clearInterval(timer)
    })

    // ── 胶囊「查记忆」：把输入框里的词拿去查，结果插回输入框 ──────────
    ctx.dshGo.on('mem-recall', (scope, event) => {
      const odd = w(event?.locale)
      if (backend === undefined) return { toast: odd.unavailableTitle }
      const draft = typeof scope?.draft === 'string' ? scope.draft.trim() : ''
      if (draft === '') return { toast: odd.noQuery }
      return {
        pending: { label: odd.searching, timeoutMs: TIMEOUT_MS },
        result: async () => {
          const result = await backend.search(draft, MAX_HITS)
          if (!result.ok) {
            return { toast: `${odd.searchFailed}：${result.reason}`.slice(0, 40) }
          }
          if (result.items.length === 0) return { toast: odd.noHit }
          const lines = result.items.map((hit) => {
            const plane = planeLabel(hit.plane, event?.locale)
            return `- [${plane}] ${String(hit.title ?? '').trim()}`
          })
          return {
            insert: `相关记忆（${result.items.length} 条）：\n${lines.join('\n')}`.slice(0, 2000),
            toast: odd.hitCount(result.items.length, result.total),
          }
        },
      }
    })

    // ── 菜单「记进记忆」：把这条回复存成 explicit 要点 ────────────────
    ctx.dshGo.on('mem-remember', (scope, event) => {
      const odd = w(event?.locale)
      if (backend === undefined) return { toast: odd.unavailableTitle }
      const message = typeof scope?.message === 'string' ? scope.message.trim() : ''
      if (message === '') return { toast: odd.bodyEmpty }
      // 标题取首行，只去掉行首的 Markdown 标记与多余空白；连字符等有意义的字符要保留。
      const firstLine = message.split('\n')[0].replace(/^\s*[#>*\-+`]+\s*/, '').replace(/\s+/g, ' ').trim()
      const title = firstLine.slice(0, 60) || odd.title
      return {
        pending: { label: odd.saving, timeoutMs: TIMEOUT_MS },
        result: async () => {
          const result = await backend.write({
            plane: 'explicit',
            title,
            body: message.slice(0, 4000),
            readWhen: '',
          })
          if (!result.ok) {
            return { toast: `${odd.saveFailed}：${result.reason}`.slice(0, 40) }
          }
          return { toast: odd.saved }
        },
      }
    })

    ctx.effect(() => () => {
      listeners.clear()
      states.clear()
    })
  })
}

/** 秒级时间戳（abook 的 updated_at 用的是秒）转成本地可读时间。 */
function formatTime(value) {
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const date = new Date(seconds * 1000)
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

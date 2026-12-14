// 记忆库插件：把 abook 的分层记忆与凭据保险箱放到 dsh-go 的原生界面里。
// 结构变化用 refresh，检索/新建等只改数据的耗时操作用 pending + patch。
// 不在没有点按时做有副作用的事；insert 永远不自动发送。
import { randomUUID } from 'node:crypto'
import { displayReadWhen, messageKey, messageSource, readConversationExcerpt, withMessageSource } from './message-memory.js'
import { createBackend, PLANES } from './abook.js'
import { attachWeb } from './web.js'
import { attachHost } from './host.js'
import { clip, joinPages, memoryData, memoryView, PAGE_SIZE, pageCount, prefix, splitPages, stripData } from './view.js'
import { planeLabel, words } from './words.js'

export const name = 'dsh-aurorix-agentbook'

const TIMEOUT_MS = 20_000
// 旧桥接的点按应答窗口是 3 秒，留出传输与界面处理时间。
const MESSAGE_REPLY_MS = 2_000
const COPY_LIMIT = 8000
const refresh = { refresh: 'memory-home' }
const editKey = () => `edit_${randomUUID().replaceAll('-', '')}`
const lastOffset = (total) => Math.max(0, Math.ceil(total / PAGE_SIZE) - 1) * PAGE_SIZE
const validOffset = (offset, total) => Number.isSafeInteger(offset) && offset >= 0 && offset < total && offset % PAGE_SIZE === 0
const editable = (d) => d?.kind === 'vault' ? !!d.version : d?.kind === 'memory' && !!d.revision
function vaultError(purpose, body, odd) {
  if (/[\r\n\u2028\u2029]/u.test(purpose)) return odd.vaultSingleLine
  if (!purpose.trim()) return odd.vaultPurposeEmpty
  if (/[\p{White_Space}\uFEFF]$/u.test(body)) return odd.vaultBodyEnd
  if (!body) return odd.bodyEmpty
}
const clearDetail = {
  detail: undefined, detailPage: 0, detailEditing: false, detailPages: undefined,
  detailDelete: undefined, editKey: undefined, opening: undefined,
}

/** cordis 的 config 可能是普通对象，也可能是带 get() 的句柄。 */
function readSettings(config) {
  const get = (key) => {
    const value = config && config[key]
    return value && typeof value.get === 'function' ? value.get() : value
  }
  return {
    abookPath: String(get('abookPath') || ''),
    root: String(get('root') || ''),
    home: String(get('home') || ''),
  }
}

export function apply(ctx, config) {
  const settings = readSettings(config)
  const backend = createBackend({
    configured: settings.abookPath || undefined,
    root: settings.root || undefined,
    home: settings.home || undefined,
  })
  const w = (locale) => words(locale)
  const states = new Map()
  const listeners = new Map()
  const feedbackTimers = new Map()
  const stripFeeds = new Map()
  const notePushes = new Set()
  const writing = new Set()
  const keyOf = (scope) => (typeof scope?.sessionId === 'string' ? scope.sessionId : '-')
  const stateOf = (scope) => {
    const key = keyOf(scope)
    if (!states.has(key)) states.set(key, { query: '', hits: [], searchTotal: 0, ...clearDetail })
    return states.get(key)
  }
  const publish = (key) => {
    for (const [push, session] of listeners) if (key === undefined || session === key) push()
  }
  const update = (scope, patch) => {
    states.set(keyOf(scope), { ...stateOf(scope), ...patch })
    publish(keyOf(scope))
  }

  const host = attachHost(ctx, {
    backend, config,
    onWrote: () => { if (states.size) void refreshCounts() },
    onSnapshot: () => {
      publish()
      for (const push of notePushes) push()
    },
  })
  const injectNow = () => {
    try { return host?.injectInfo?.() } catch { return undefined }
  }
  attachWeb(ctx, { backend, injectInfo: injectNow })
  const panelData = (scope, caps) => {
    const state = stateOf(scope)
    return memoryData(state.detail || state.layer ? state : { ...state, inject: injectNow() }, caps)
  }

  function setMessageFeedback(scope, feedback) {
    const key = keyOf(scope)
    clearTimeout(feedbackTimers.get(key))
    feedbackTimers.delete(key)
    if (feedback && feedback.tone !== 'info') {
      const timer = setTimeout(() => setMessageFeedback(scope, undefined), 25_000)
      timer.unref?.()
      feedbackTimers.set(key, timer)
    }
    update(scope, { messageFeedback: feedback })
  }

  // 库是共享的。每轮只读一次、广播一次；慢到的旧结果不能覆盖更新的计数。
  let countRequest = 0
  async function refreshCounts() {
    const request = ++countRequest
    const result = await backend.context()
    if (request !== countRequest) return
    const counts = result.ok
      ? { ok: true, total: result.total, planes: result.planes ?? {}, hasCredentialPlane: result.hasCredentialPlane }
      : { ok: false }
    for (const [key, state] of states) states.set(key, { ...state, ...counts, loadedAt: Date.now() })
    publish()
  }

  // 普通分层按需只取一页，凭据列表只取元数据。只有保险箱专搜允许匹配凭据正文。
  async function loadPage(plane, query, offset) {
    if (plane !== 'credentials') return backend.list(plane, { limit: PAGE_SIZE, offset, full: false })
    if (query) return backend.vaultSearch(query, PAGE_SIZE, offset, { metadataOnly: true })
    const list = await backend.vaultList()
    if (!list.ok) return list
    const total = list.items.length
    const start = Math.min(offset, lastOffset(total))
    return { ok: true, items: list.items.slice(start, start + PAGE_SIZE), total, offset: start }
  }

  async function refreshLayer(scope, offset, query) {
    const { layer } = stateOf(scope)
    if (!layer) return
    const key = layer === 'credentials' ? 'vault' : 'browse'
    const previous = stateOf(scope)[key]
    const pending = { items: [], loaded: false, query: query ?? previous?.query ?? '', offset: offset ?? previous?.offset ?? 0 }
    update(scope, { [key]: pending })
    let result = await loadPage(layer, pending.query, pending.offset)
    if (stateOf(scope)[key] !== pending) return
    // 删除了末页最后一条（也可能来自 Web），回到最近的有效页。
    if (result.ok && !result.items.length && result.total > 0 && pending.offset > 0) {
      result = await loadPage(layer, pending.query, lastOffset(result.total))
      if (stateOf(scope)[key] !== pending) return
    }
    update(scope, { [key]: result.ok
      ? { items: result.items, loaded: true, query: pending.query, offset: result.items.length ? result.offset : 0,
          total: result.total, incomplete: result.unreadable > 0 }
      : { ...pending, loaded: true, error: true } })
  }

  async function searchInto(scope, query, offset = 0) {
    const request = randomUUID()
    update(scope, { searching: true, searchError: false, searchIncomplete: false, query, hits: [], searchTotal: 0, searchOffset: offset, searchRequest: request })
    let result = await backend.panelSearch(query, PAGE_SIZE, offset)
    if (stateOf(scope).searchRequest !== request) return
    if (result.ok && !result.items.length && result.total > 0 && offset > 0) {
      result = await backend.panelSearch(query, PAGE_SIZE, lastOffset(result.total))
      if (stateOf(scope).searchRequest !== request) return
    }
    if (!result.ok) {
      update(scope, { searching: false, searchError: true })
      return
    }
    update(scope, {
      searching: false, hits: result.items, searchTotal: result.total, searchOffset: result.items.length ? result.offset : 0,
      searchIncomplete: result.vault_available === false || result.vault_skipped > 0,
    })
  }

  function refreshMemoryList(scope) {
    const state = stateOf(scope)
    return Promise.all([refreshCounts(), state.layer ? refreshLayer(scope)
      : state.query ? searchInto(scope, state.query, state.searchOffset) : undefined])
  }

  // 延后结果可能在换页之后才返回。不能把另一页的表单，尤其是凭据，作为旧操作的 patch 发出。
  function deferred(scope, event, label, work) {
    const layer = stateOf(scope).layer
    return { pending: { label: clip(label, 16), timeoutMs: TIMEOUT_MS }, result: async () => {
      const toast = await work()
      const current = stateOf(scope)
      if (current.detail || current.layer !== layer) return { toast: toast || w(event?.locale).staleForm }
      return { patch: panelData(scope, { locale: event?.locale }), ...(toast ? { toast } : {}) }
    } }
  }

  // 调用原生记录入口时始终重新读取，不信任列表的预览、版本和标题。
  async function openDetail(scope, event, vault) {
    const odd = w(event?.locale)
    const id = vault ? event?.value?.ident : event?.value?.id
    const failure = vault ? odd.vaultReadFailed : odd.readFailed
    const current = stateOf(scope)
    if (typeof id !== 'string' || !id) return { toast: failure }
    if (current.layer && (vault ? current.layer !== 'credentials' : !current.browse?.items.some((x) => x.id === id))) {
      return { toast: odd.staleForm }
    }
    const opening = randomUUID()
    update(scope, { opening })
    const read = vault ? await backend.vaultGet(id) : await backend.read(id)
    if (stateOf(scope).opening !== opening) return { toast: odd.staleForm }
    const record = read.record
    if (!read.ok || !record || record.status === 'deleted') {
      update(scope, { opening: undefined })
      if (read.code === 'not_found' || record?.status === 'deleted') {
        void refreshMemoryList(scope)
        return { toast: odd.entryGone }
      }
      return { toast: failure }
    }
    const item = vault && current.vault?.items.find((x) => x.ident === id)
    const detail = vault ? {
      kind: 'vault', id: record.ident, title: record.ident, version: record.version,
      purpose: record.purpose, bytes: Buffer.byteLength(record.body, 'utf8'),
      updated: item?.when ?? '', verified: item?.verified, body: record.body,
    } : {
      kind: 'memory', id: String(record.id ?? id), title: String(record.title ?? ''),
      plane: String(record.plane ?? ''), readWhen: String(record.read_when ?? ''),
      updated: formatTime(record.updated_at), body: String(record.content ?? ''), revision: record.revision,
    }
    update(scope, { ...clearDetail, detail })
    return refresh
  }

  function writeFailure(scope, d, result, odd, message) {
    const stale = ['conflict', 'not_found', 'unknown'].includes(result.code)
    if (stale && stateOf(scope).detail === d) {
      // 旧正文失去编辑和删除资格，必须重新读。不能给它补上最新修订号。
      update(scope, { ...clearDetail, detail: { ...d, revision: undefined, version: undefined, stale: true } })
    }
    const toast = result.code === 'unknown' ? odd.deleteUnknown : stale ? odd.deleteChanged : message
    return { toast, ...(stale || !stateOf(scope).detailEditing ? refresh : {}) }
  }

  // 删除成功后清掉可能由另一个入口删掉的详情，列表按当前位置重新读。
  // 删的是已经换掉的那一条时也要刷新，但不报「已删除」，避免把别的记录的结果说成本条。
  function removedDetail(scope, d, odd) {
    const current = stateOf(scope).detail === d
    if (current) update(scope, clearDetail)
    void refreshMemoryList(scope)
    return { ...(current ? { toast: odd.deleted } : {}), ...refresh }
  }

  // 普通记忆直接删除。同一个详情对象在一次点按窗口内只交出一笔请求，
  // 连点第二下不会拿旧版本再删一次。调用方负责 exclusive 互斥，这里不再包一层。
  async function removeDetail(scope, d, odd) {
    if (stateOf(scope).detail !== d || !editable(d)) return { toast: odd.deleteChanged }
    const result = await backend.deleteMemory({ id: d.id, plane: d.plane, revision: d.revision })
    if (!result.ok) return writeFailure(scope, d, result, odd, odd.deleteFailed)
    return removedDetail(scope, d, odd)
  }

  async function saveDetail(scope, event, append) {
    const odd = w(event?.locale)
    const current = stateOf(scope)
    const { detail: d, detailPage: page, editKey: key } = current
    const values = event?.value?.values ?? {}
    const field = (name) => values[`data.${key}.${name}`]
    const text = field(append ? 'append' : 'body')
    if (!editable(d) || !current.detailEditing || !key || typeof text !== 'string') return { toast: odd.staleForm }
    const pages = [...current.detailPages]
    if (append) {
      if (text.trim() === '') return { toast: odd.bodyEmpty }
      const last = pages.pop()
      pages.push(...splitPages(last + text))
    } else pages[page] = text
    const body = joinPages(pages)
    const vault = d.kind === 'vault'
    if (!vault && !body.trim()) return { toast: odd.bodyEmpty }
    const edited = (name, original) => !append && typeof field(name) === 'string' ? field(name).trim() : original
    const title = vault ? d.title : edited('title', d.title)
    const purpose = vault ? (!append && typeof field('purpose') === 'string' ? field('purpose') : d.purpose) : undefined
    const visibleReadWhen = vault ? '' : edited('readWhen', displayReadWhen(d.readWhen))
    if (messageSource(visibleReadWhen)) return { toast: odd.saveFailed }
    const readWhen = vault ? '' : withMessageSource(d.readWhen, visibleReadWhen)
    if (!title) return { toast: odd.titleEmpty }
    if (vault) {
      const invalid = vaultError(purpose, body, odd)
      if (invalid) return { toast: invalid }
    }
    const result = vault ? await backend.vaultPut({ ident: d.id, purpose, body, expectedVersion: d.version })
      : await backend.update({ id: d.id, title, body, readWhen, revision: d.revision })
    if (!result.ok) return writeFailure(scope, d, result, odd, odd.saveFailed)
    if (stateOf(scope).editKey !== key) return { toast: odd.editedOk, ...refresh }
    const record = result.record ?? {}
    const detail = vault
      ? { ...d, body, purpose, bytes: Buffer.byteLength(body, 'utf8'), version: result.version, updated: '', verified: undefined }
      : { ...d, body, title, readWhen: record.read_when ?? readWhen, revision: record.revision, updated: formatTime(record.updated_at) }
    const more = editable(detail) && (append || page + 1 < pages.length)
    update(scope, {
      detail, detailEditing: more, detailPages: more ? pages : undefined,
      detailPage: more ? (append ? pages.length - 1 : page + 1) : 0,
      editKey: more ? editKey() : undefined,
    })
    return { ...refresh, toast: append ? odd.appendedOk : odd.editedOk }
  }

  // 一次只允许一笔详情写入。第二次点按即使紧跟在首次完成之后，也会因绑定已换代被拦住。
  function exclusive(handler) {
    return async (scope, event) => {
      const session = keyOf(scope)
      if (writing.has(session)) return { toast: w(event?.locale).busy }
      writing.add(session)
      try { return await handler(scope, event) } finally { writing.delete(session) }
    }
  }

  const turnPage = (delta) => (scope, event) => {
    const current = stateOf(scope)
    if (!current.detail || current.detailEditing || current.detailDelete) return { toast: w(event?.locale).staleForm }
    update(scope, { detailPage: Math.max(0, Math.min(pageCount(current.detail.body) - 1, current.detailPage + delta)) })
    return refresh
  }

  ctx.inject(['dshGo'], (ctx) => {
    ctx.logger?.info?.(`dsh-aurorix-agentbook: 记忆库已接入（${backend.bin}）`)
    ctx.dshGo.panel('memory-home', {
      view: (scope, caps) => memoryView(stateOf(scope), caps),
      data: (scope, emit, caps) => {
        const push = () => emit(panelData(scope, caps))
        listeners.set(push, keyOf(scope))
        push()
        void refreshCounts()
        return () => listeners.delete(push)
      },
      actions: {
        'open-layer': (scope, event) => {
          const layer = event?.value?.plane
          if (!PLANES.includes(layer) && layer !== 'credentials') return { toast: w(event?.locale).staleForm }
          update(scope, { ...clearDetail, layer, browse: undefined, vault: undefined, vaultDraftNote: '' })
          void refreshLayer(scope, 0, '')
          return refresh
        },
        'layer-back': (scope) => {
          update(scope, { ...clearDetail, layer: undefined, browse: undefined, vault: undefined, vaultDraftNote: '' })
          void refreshMemoryList(scope)
          return refresh
        },
        'layer-page': (scope, event) => {
          const { layer, browse } = stateOf(scope)
          const { plane, offset } = event?.value ?? {}
          if (plane !== layer || !browse?.loaded || !validOffset(offset, browse.total)) return { toast: w(event?.locale).staleForm }
          return deferred(scope, event, w(event?.locale).loading, () => refreshLayer(scope, offset))
        },
        recall: (scope, event) => {
          const odd = w(event?.locale)
          const raw = event?.value?.values?.['data.query']
          const query = typeof raw === 'string' ? raw.trim() : ''
          if (!query) return { toast: odd.noQuery }
          return deferred(scope, event, odd.searching, async () => {
            await searchInto(scope, query)
            if (stateOf(scope).searchError) return odd.searchFailed
          })
        },
        'search-page': (scope, event) => {
          const state = stateOf(scope)
          const offset = event?.value?.offset
          if (state.searching || !state.query || !validOffset(offset, state.searchTotal)) return { toast: w(event?.locale).staleForm }
          return deferred(scope, event, w(event?.locale).searching, () => searchInto(scope, state.query, offset))
        },
        save: (scope, event) => {
          const odd = w(event?.locale)
          const values = event?.value?.values ?? {}
          const text = (path) => (typeof values[path] === 'string' ? values[path] : '')
          const draft = {
            plane: text('data.draft.plane') || 'explicit', title: text('data.draft.title').trim(),
            body: text('data.draft.body'), readWhen: text('data.draft.readWhen').trim(),
          }
          if (!PLANES.includes(draft.plane) || messageSource(draft.readWhen)) return { toast: odd.saveFailed }
          if (!draft.title) return { toast: odd.titleEmpty }
          if (!draft.body.trim()) return { toast: odd.bodyEmpty }
          return deferred(scope, event, odd.saving, async () => {
            const result = await backend.write(draft)
            if (!result.ok) return odd.saveFailed
            update(scope, { draft: { plane: draft.plane }, draftNote: `${odd.saved} · ${clip(draft.title, 80)}` })
            await refreshMemoryList(scope)
          })
        },
        'open-hit': (scope, event) => openDetail(scope, event, false),
        'open-vault': (scope, event) => openDetail(scope, event, true),
        'detail-edit': (scope, event) => {
          const current = stateOf(scope)
          if (!editable(current.detail) || current.detailEditing || current.detailDelete) return { toast: w(event?.locale).staleForm }
          update(scope, { detailEditing: true, editKey: editKey(), detailPages: splitPages(current.detail.body) })
          return refresh
        },
        'detail-cancel': (scope) => {
          update(scope, { detailEditing: false, detailPages: undefined, editKey: undefined })
          return refresh
        },
        'detail-page-prev': turnPage(-1),
        'detail-page-next': turnPage(1),
        'detail-save': exclusive((scope, event) => saveDetail(scope, event, false)),
        'detail-append': exclusive((scope, event) => saveDetail(scope, event, true)),
        'vault-filter': (scope, event) => {
          const raw = event?.value?.values?.['data.vaultQuery']
          const query = typeof raw === 'string' ? raw.trim() : ''
          if (stateOf(scope).layer !== 'credentials') return { toast: w(event?.locale).staleForm }
          return deferred(scope, event, w(event?.locale).searching, () => refreshLayer(scope, 0, query))
        },
        'vault-page': (scope, event) => {
          const { vault } = stateOf(scope)
          const offset = event?.value?.offset
          if (!vault?.loaded || !validOffset(offset, vault.total)) return { toast: w(event?.locale).staleForm }
          return deferred(scope, event, w(event?.locale).searching, () => refreshLayer(scope, offset))
        },
        'vault-save': (scope, event) => {
          const odd = w(event?.locale)
          const values = event?.value?.values ?? {}
          const text = (path) => (typeof values[path] === 'string' ? values[path] : '')
          const draft = { ident: text('data.vaultDraft.ident').trim(), purpose: text('data.vaultDraft.purpose'), body: text('data.vaultDraft.body') }
          if (!draft.ident) return { toast: odd.vaultIdentEmpty }
          const invalid = vaultError(draft.purpose, draft.body, odd)
          if (invalid) return { toast: invalid }
          if (stateOf(scope).layer !== 'credentials') return { toast: odd.staleForm }
          return deferred(scope, event, odd.saving, async () => {
            const result = await backend.vaultPut({ ...draft, expectedVersion: null })
            if (!result.ok) return result.code === 'conflict' ? odd.vaultExists : odd.vaultSaveFailed
            if (stateOf(scope).layer !== 'credentials') return odd.vaultSaved
            update(scope, { vaultDraftNote: `${odd.vaultSaved} · ${clip(draft.ident, 80)}` })
            await refreshLayer(scope, 0, '')
          })
        },
        // 普通记忆一次点按就永久删除；凭据仍要在这里进确认页，再点一次「永久删除」。
        'detail-delete': exclusive((scope, event) => {
          const odd = w(event?.locale)
          const d = stateOf(scope).detail
          if (stateOf(scope).detailEditing || !editable(d)) return { toast: odd.deleteChanged }
          if (d.kind !== 'vault') return removeDetail(scope, d, odd)
          update(scope, { detailDelete: { target: d, token: randomUUID() } })
          return refresh
        }),
        'detail-delete-confirm': exclusive(async (scope, event) => {
          const odd = w(event?.locale)
          const { detail: d, detailDelete: request } = stateOf(scope)
          if (!request || request.token !== event?.value?.token || request.target !== d || !editable(d)) return { toast: odd.deleteChanged }
          update(scope, { detailDelete: undefined })
          if (event.value.confirmed !== true) return refresh
          const result = d.kind === 'vault'
            ? await backend.vaultDelete({ ident: d.id, expectedVersion: d.version })
            : await backend.deleteMemory({ id: d.id, plane: d.plane, revision: d.revision })
          if (!result.ok) return writeFailure(scope, d, result, odd, odd.deleteFailed)
          return removedDetail(scope, d, odd)
        }),
        'detail-back': (scope) => {
          update(scope, clearDetail)
          void refreshMemoryList(scope)
          return refresh
        },
        'inject-detail': (scope, event) => {
          const odd = w(event?.locale)
          const text = String(injectNow()?.text ?? '')
          if (!text) return { toast: odd.injectNever }
          update(scope, { ...clearDetail, detail: { id: odd.injectTitle, kind: 'inject', title: odd.injectTitle,
            bytes: Buffer.byteLength(text, 'utf8'), body: text } })
          return refresh
        },
        'detail-copy': (scope, event) => {
          const odd = w(event?.locale)
          const detail = stateOf(scope).detail
          if (!detail) return { toast: odd.readFailed }
          if (!detail.body) return { toast: odd.bodyEmpty }
          if (detail.body.length > COPY_LIMIT) {
            const copy = prefix(detail.body, COPY_LIMIT)
            return { copy, toast: clip(odd.copiedPartial(copy.length), 40) }
          }
          return { copy: detail.body, toast: odd.copied }
        },
        reload: (scope, event) => deferred(scope, event, w(event?.locale).loading, async () => { await refreshMemoryList(scope) }),
      },
    })

    // 当前会话的消息操作统一在状态条上反馈，不依赖短提示的显示频率。
    ctx.dshGo.strip('memory-strip', (scope, emit, caps) => {
      const push = () => emit(stripData(stateOf(scope), caps?.locale))
      const key = keyOf(scope)
      const feeds = stripFeeds.get(key) ?? new Set()
      feeds.add(push)
      stripFeeds.set(key, feeds)
      listeners.set(push, key)
      push()
      void refreshCounts()
      const timer = setInterval(() => void refreshCounts(), 60_000)
      return () => {
        clearInterval(timer)
        listeners.delete(push)
        feeds.delete(push)
        if (!feeds.size && stripFeeds.get(key) === feeds) stripFeeds.delete(key)
      }
    })

    // 回合脚注只报告快照体积，不将库中按需读取的记录数称为已注入的标题数。
    ctx.dshGo.turnNote('memory-inject', (scope, emit, caps) => {
      const show = () => {
        const info = injectNow()
        if (info === undefined || info.enabled !== true) return
        const bytes = Number(info.bytes) || 0
        if (bytes === 0) return
        const kb = Math.max(1, Math.round(bytes / 1024))
        const text = words(caps?.locale).injectNoteOnTurn(kb)
        if (text.length > 16) return
        const turnId = typeof scope?.turnId === 'string' ? scope.turnId : ''
        if (turnId === '') return
        emit({ [turnId]: { text, tone: info.changed === true ? 'info' : undefined } })
      }
      show()
      notePushes.add(show)
      return () => notePushes.delete(show)
    })

    // ── 胶囊「查记忆」：把输入框里的词拿去查，结果插回输入框 ──────────
    ctx.dshGo.on('mem-recall', (scope, event) => {
      const odd = w(event?.locale)
      const draft = typeof scope?.draft === 'string' ? scope.draft.trim() : ''
      if (draft === '') return { toast: odd.noQuery }
      return {
        pending: { label: odd.searching, timeoutMs: TIMEOUT_MS },
        result: async () => {
          const result = await backend.search(draft, PAGE_SIZE)
          if (!result.ok) return { toast: odd.searchFailed }
          if (result.items.length === 0) return { toast: odd.noHit }
          const lines = result.items.map((hit) => {
            const plane = planeLabel(hit.plane, event?.locale)
            return `- [${plane}] ${String(hit.title ?? '').trim()}`
          })
          return {
            insert: clip(`${odd.relatedMemories(result.items.length)}\n${lines.join('\n')}`, 2000),
            toast: clip(result.loose === true ? odd.hitCountLoose(result.items.length, result.total)
              : odd.hitCount(result.items.length, result.total), 40),
          }
        },
      }
    })

    const history = {}
    ctx.inject(['sessions'], (scope) => {
      history.sessions = scope.sessions
      return () => { delete history.sessions }
    })
    ctx.inject(['sessionPersistence'], (scope) => {
      history.sessionPersistence = scope.sessionPersistence
      return () => { delete history.sessionPersistence }
    })

    const messageAction = (forget) => async (scope, event) => {
      const odd = w(event?.locale)
      const source = messageKey(scope)
      if (!source) return { toast: odd.messageUnavailable }
      const key = keyOf(scope)
      const working = { label: forget ? 'removing' : 'saving', tone: 'info' }
      setMessageFeedback(scope, working)
      const work = (async () => {
        const failure = forget ? 'deleteFailed' : 'saveFailed'
        let result
        try {
          result = forget ? await backend.deleteMessageMemory(source)
            : await backend.saveMessageMemory(source, async () => {
              let excerpt
              try { excerpt = await readConversationExcerpt(history, scope, event?.signal) }
              catch { return { ok: false, reason: odd.messageUnavailable } }
              if (!excerpt?.reply.trim()) return { ok: false, reason: odd.messageUnavailable }
              if (!excerpt.user.trim()) return { ok: false, reason: odd.previousUserUnavailable }
              const title = clip(excerpt.reply.split('\n')[0].replace(/^\s*[#>*\-+`]+\s*/, '').replace(/\s+/g, ' ').trim(), 60) || odd.title
              const body = `## ${odd.messageUser}\n\n${excerpt.user}\n\n## ${odd.messageAssistant}\n\n${excerpt.reply}`
              return { ok: true, title, body }
            })
        } catch {
          result = { ok: false }
        }
        const label = result.ok
          ? forget ? 'forgotMessage' : result.already ? 'alreadyRemembered' : 'saved'
          : forget && result.code === 'unknown' ? 'deleteUnknown'
            : forget && result.code === 'not_found' ? 'notRemembered' : failure
        const current = states.get(key)
        if (current?.messageFeedback === working) {
          setMessageFeedback(scope, { label, tone: result.ok ? 'good' : 'warn' })
        }
        if (current && result.ok && !result.already) void refreshMemoryList(scope)
        const failureLabel = odd[label].replace(/[：:]$/, '')
        return { toast: label === failure && result.reason
          ? clip(`${failureLabel}：${result.reason}`, 40)
          : label === failure ? failureLabel : odd[label] }
      })()
      // 两个菜单动作都不需要延后结果流。状态条已接通就只走状态条，
      // 否则在点按窗口内返回一次短提示，耗时结果仍保留给状态条重连后读取。
      if (stripFeeds.has(key)) return
      let replyTimer
      try {
        const deadline = new Promise((resolve) => { replyTimer = setTimeout(resolve, MESSAGE_REPLY_MS) })
        return await Promise.race([work, deadline])
      } finally {
        clearTimeout(replyTimer)
      }
    }
    ctx.dshGo.on('mem-remember', messageAction(false))
    ctx.dshGo.on('mem-forget', messageAction(true))

    ctx.effect(() => () => {
      for (const timer of feedbackTimers.values()) clearTimeout(timer)
      feedbackTimers.clear()
      stripFeeds.clear()
      listeners.clear()
      states.clear()
      notePushes.clear()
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

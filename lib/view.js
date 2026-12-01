// 记忆库面板与保险箱面板的视图。结构只写一次，数值全部走绑定，
// 桥接推小差量而不是重新画整棵树。
//
// 详情页是一个整页视图：点一条记录后由 refresh 重画成详情，点「返回」再画回列表。
//
// 正文一律按页处理，不分长短：
// - 手机端一个输入框最多 2000 字，一次表单提交的值最多 4 KiB，这是宿主协议的上限，
//   中文按 3 字节算，一页 600 字留足余量——所以长记录不是「编辑不了」，而是「分页编辑」。
// - 读的时候同样分页，翻页看完全文，不做「只显示前 8000 字」的截断。
import { PLANES } from './abook.js'
import { isEnglish, planeLabel, words } from './words.js'

const b = (path) => ({ $: `data.${path}` })

const overviewPlaneCount = (state) => PLANES.length + Number(state.hasCredentialPlane === true)

/** 每页字数：中文 3 字节/字，600 字加上标题与读时机仍在单次提交的 4 KiB 预算内。 */
export const PAGE_CHARS = 600

const clip = (text, max) => {
  const s = String(text ?? '')
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`
}

/** 当前要显示/编辑的那一页正文。整篇正文不推给 App。 */
function currentPageText(state) {
  const pages = Array.isArray(state.detailPages) ? state.detailPages : undefined
  const index = Math.max(0, Math.trunc(Number(state.detailPage) || 0))
  if (pages !== undefined && pages.length > 0) return pages[Math.min(index, pages.length - 1)] ?? ''
  return pageSlice(state.detail?.body ?? '', index).text
}

/** 当前详情一共多少页。 */
function totalPages(state) {
  if (Array.isArray(state.detailPages) && state.detailPages.length > 0) return state.detailPages.length
  return pageSlice(state.detail?.body ?? '', 0).pages
}

/** 正文分成多少页；空正文也算一页，编辑时才有地方输入。 */
export function pageCount(raw) {
  return Math.max(1, Math.ceil(String(raw ?? '').length / PAGE_CHARS))
}

/** 第 index 页的正文；越界自动夹到合法范围。 */
export function pageSlice(raw, index) {
  const source = String(raw ?? '')
  const pages = pageCount(source)
  const page = Math.min(Math.max(0, Math.trunc(Number(index) || 0)), pages - 1)
  return { page, pages, text: source.slice(page * PAGE_CHARS, (page + 1) * PAGE_CHARS), total: source.length }
}

/**
 * 把正文切成固定的页数组，编辑期间只在这个数组上改。
 * 不能按「第 i 页 = 第 i 段 600 字」去改：某一页加长之后，后面每页的边界都会挪位，
 * 再存下一页就会替换到错的地方、把原文吃掉。数组一旦切好，页与页互不影响。
 */
export function splitPages(raw) {
  const source = String(raw ?? '')
  if (source === '') return ['']
  const pages = []
  for (let i = 0; i < source.length; i += PAGE_CHARS) pages.push(source.slice(i, i + PAGE_CHARS))
  return pages
}

/** 页数组拼回整篇正文。 */
export function joinPages(pages) {
  return Array.isArray(pages) ? pages.join('') : ''
}

/** 面板视图。分成记忆与保险箱两段；详情打开时整页换成详情。 */
export function memoryView(state, caps = {}) {
  const w = words(caps?.locale)
  if (state?.detail !== undefined && state.detail !== null) return detailView(state, caps)

  const hasForm = Array.isArray(caps?.components)
    && caps.components.includes('textField')
    && caps.components.includes('form')
    && caps.components.includes('select')

  if (!hasForm) {
    return {
      type: 'stack',
      title: w.title,
      children: [
        { type: 'text', text: w.hitCount(0, 0), tone: 'muted' },
        { type: 'keyValue', items: b('planePairs') },
        { type: 'callout', text: w.unavailableMessage, tone: 'warn' },
      ],
    }
  }

  return {
    v: 2,
    type: 'stack',
    title: w.title,
    accent: 'teal',
    style: { gap: 'M' },
    children: [
      // 一、分层计数
      // 一块就够：总数当主数字，平面数做说明；原来两个 metric 各占一整行
      { type: 'metric', label: w.total, value: b('total'), caption: b('planeSummary'), tone: 'info' },
      // 平面计数两列并排：7 行压到 4 行，省下的正是面板最容易铺张的那一段
      { type: 'table', columns: [w.writePlane, w.countOrStatus, w.writePlane, w.countOrStatus], rows: { $: 'data.planeGrid' } },

      // 二、召回：关键词 + 结果，点一条进详情
      { type: 'divider', size: 'S' },
      { type: 'form', label: w.recall, submit: 'recall', submitLabel: w.recallBtn, children: [
        { type: 'textField', label: w.queryLabel, bind: 'data.query', placeholder: w.recallPlaceholder, maxLength: 120 },
      ] },
      { type: 'text', text: b('resultNote'), tone: 'muted' },
      { type: 'list', items: { $: 'data.hits' } },

      // 三、写入普通记忆（默认收起，避免面板太长）
      { type: 'divider', size: 'S' },
      { type: 'collapsible', label: w.save, expanded: false, children: [
        { type: 'form', submit: 'save', submitLabel: w.save, children: [
          { type: 'select', label: w.writePlane, bind: 'data.draft.plane', options: [
            { label: planeLabel('soul', caps?.locale), value: 'soul' },
            { label: planeLabel('rules', caps?.locale), value: 'rules' },
            { label: planeLabel('profile', caps?.locale), value: 'profile' },
            { label: planeLabel('explicit', caps?.locale), value: 'explicit' },
            { label: planeLabel('long_term', caps?.locale), value: 'long_term' },
            { label: planeLabel('episodic', caps?.locale), value: 'episodic' },
          ] },
          { type: 'textField', label: w.writeTitle, bind: 'data.draft.title', placeholder: w.writeTitlePlaceholder, maxLength: 160, required: true, minLength: 1 },
          { type: 'textField', label: w.writeBody, bind: 'data.draft.body', placeholder: w.writeBodyPlaceholder, multiline: true, maxLines: 6, maxLength: 2000, required: true, minLength: 1 },
          { type: 'textField', label: w.writeReadWhen, bind: 'data.draft.readWhen', placeholder: w.writeReadWhen, maxLength: 200 },
        ] },
        { type: 'text', text: b('draftNote'), tone: 'muted' },
      ] },

      // 四、保险箱：独立平面，列表只带标识与用途，正文点开才解密
      { type: 'divider', size: 'S' },
      // 标题和说明原来各占一行，说的是同一件事：合成一行标题「保险箱 · 凭据单独存放」
      { type: 'text', text: `${w.vaultTitle} · ${w.vaultHint}`, style: { size: 'subtitle', weight: 'semibold' } },
      { type: 'form', submit: 'vault-filter', submitLabel: w.vaultFilterBtn, children: [
        { type: 'textField', label: w.vaultQueryLabel, bind: 'data.vaultQuery', placeholder: w.vaultQueryPlaceholder, maxLength: 120 },
      ] },
      { type: 'text', text: b('vaultNote'), tone: 'muted' },
      { type: 'list', items: { $: 'data.vaultRows' } },
      { type: 'collapsible', label: w.vaultSave, expanded: false, children: [
        { type: 'form', submit: 'vault-save', submitLabel: w.vaultSave, children: [
          { type: 'textField', label: w.vaultIdent, bind: 'data.vaultDraft.ident', placeholder: w.vaultIdentPlaceholder, maxLength: 120, required: true, minLength: 1 },
          { type: 'textField', label: w.vaultPurpose, bind: 'data.vaultDraft.purpose', placeholder: w.vaultPurposePlaceholder, maxLength: 400, required: true, minLength: 1 },
          { type: 'textField', label: w.vaultBody, bind: 'data.vaultDraft.body', placeholder: w.vaultBodyPlaceholder, multiline: true, maxLines: 6, maxLength: 2000, required: true, minLength: 1 },
        ] },
        { type: 'text', text: b('vaultDraftNote'), tone: 'muted' },
      ] },

      { type: 'actions', items: [
        { label: w.retry, icon: 'refresh', action: 'reload', style: 'plain' },
      ] },
    ],
  }
}

/** 单条记录的详情页：标题、元信息、分段正文，底部返回与复制。 */
function detailView(state, caps) {
  const w = words(caps?.locale)
  const d = state.detail
  const isVault = d.kind === 'vault'
  const meta = isVault
    ? [
        [w.detailPurpose, d.purpose === '' ? '—' : clip(d.purpose, 160)],
        [w.detailBytes, `${Number(d.bytes) || 0} B`],
        [w.detailVerified, d.verified === true ? w.detailVerifiedYes : w.detailVerifiedNo],
        [w.detailUpdated, d.updated === '' ? '—' : d.updated],
      ]
    : [
        [w.detailPlane, planeLabel(d.plane, caps?.locale)],
        [w.detailReadWhen, clip(d.readWhen === '' ? w.detailNoReadWhen : d.readWhen, 160)],
        [w.detailId, d.id],
        [w.detailUpdated, d.updated === '' ? '—' : d.updated],
      ]

  const hasForm = caps?.components === undefined || caps.components.includes('form')
  const pageNo = Math.min(Math.max(0, Math.trunc(Number(state.detailPage) || 0)), Math.max(0, totalPages(state) - 1))
  // 编辑态：正文按页放进输入框。手机端一个框最多 2000 字，一页 600 字，所以多长的记录都能改。
  if (state.detailEditing === true && hasForm) {
    const dft = state.detailDraft ?? {}
    const pageText = currentPageText(state)
    const pageTotal = totalPages(state)
    const fields = isVault
      ? [
          { type: 'textField', label: w.editPurpose, bind: 'data.detailDraft.purpose', placeholder: w.detailPurpose, maxLength: 200, value: dft.purpose ?? '' },
          { type: 'textField', label: w.editBody, bind: 'data.detailDraft.body', multiline: true, maxLines: 8, maxLength: 2000, value: pageText },
        ]
      : [
          { type: 'textField', label: w.editTitle, bind: 'data.detailDraft.title', maxLength: 160, required: true, minLength: 1, value: dft.title ?? '' },
          { type: 'textField', label: w.editBody, bind: 'data.detailDraft.body', multiline: true, maxLines: 8, maxLength: 2000, value: pageText },
          { type: 'textField', label: w.editReadWhen, bind: 'data.detailDraft.readWhen', maxLength: 200, value: dft.readWhen ?? '' },
        ]
    // 页码说明并进表单标题；只有一页时不提页码，免得多说一句
    const note = pageTotal > 1 ? w.editPageNoteShort(pageNo + 1, pageTotal) : ''
    const kind = isVault ? w.detailVaultKind : w.detailMemoryKind
    return {
      v: 2,
      type: 'stack',
      title: w.detailTitle,
      accent: 'teal',
      style: { gap: 'M' },
      children: [
        // 页码与说明原来独占一行；并进表单标题，信息不丢、行数少一
        { type: 'form', label: note === '' ? kind : `${note} · ${kind}`, submit: 'detail-save', submitLabel: w.detailSave, children: fields },
        // 末尾追加：正文继续写长，不受单页字数限制。
        { type: 'form', label: w.appendTitle, submit: 'detail-append', submitLabel: w.appendBtn, children: [
          { type: 'textField', label: w.appendBody, bind: 'data.detailDraft.append', multiline: true, maxLines: 6, maxLength: 2000 },
        ] },
        { type: 'actions', items: [
          { label: w.detailCancel, action: 'detail-cancel', style: 'plain' },
        ] },
      ],
    }
  }

  // 阅读态一律看已落库的正文；草稿只在编辑态出现在输入框里。
  const shown = pageSlice(d.body ?? '', state.detailPage)
  // 原来先一行「普通记忆」再一行标题，两行说的是同一件事。标题本身够表意，
  // 平面信息已经在下面的元信息表里，这里不再单占一行。
  const children = [
    { type: 'text', text: clip(d.title === '' ? '—' : d.title, 200), style: { size: 'title', weight: 'semibold' } },
    // 元信息本身是一张卡片，已经和正文分开；再压一条分隔线是重复分隔
    { type: 'keyValue', items: meta },
  ]
  if (shown.text === '') children.push({ type: 'callout', text: w.bodyEmpty, tone: 'warn' })
  else children.push({ type: 'text', text: shown.text })

  if (shown.pages > 1) {
    children.push({ type: 'text', text: w.detailPageOf(shown.page + 1, shown.pages, shown.total), tone: 'muted' })
  }
  // 翻页、返回、编辑、复制并成一组：原来翻页一组、操作一组，两行按钮说的是同一件事。
  children.push({ type: 'actions', items: [
    ...(shown.pages > 1 ? [
      { label: w.prevPage, action: 'detail-page-prev', style: 'plain' },
      { label: w.nextPage, action: 'detail-page-next', style: 'plain' },
    ] : []),
    { label: w.detailBack, action: 'detail-back', style: 'plain' },
    // 既然已经点进详情页，就该能就地改——不用退回去重写一条。
    ...(hasForm ? [{ label: w.detailEdit, icon: 'pencil', action: 'detail-edit', style: 'plain' }] : []),
    { label: w.detailCopy, icon: 'copy', action: 'detail-copy', style: 'primary' },
  ] })

  return {
    v: 2,
    type: 'stack',
    title: w.detailTitle,
    accent: 'teal',
    style: { gap: 'M' },
    children,
  }
}

/**
 * 面板的数据模型。语言无关：平面名与文案在视图里，这里只给数字与键。
 * 召回结果、保险箱清单和两份草稿都在这里，切换不必重取视图。
 */
export function memoryData(state, caps = {}) {
  const w = words(caps?.locale)
  const planes = state.planes ?? {}
  const planeRows = PLANES.map((plane) => [planeLabel(plane, caps?.locale), String(planes[plane] ?? 0)])
  if (state.hasCredentialPlane === true) planeRows.push([w.credentialPlane, w.credentialStatus])
  const total = Number(state.total) || 0
  // 两列并排：把 [平面, 条数] 两两配成一行四格，纵向直接砍半。
  // 单数时右半格留空，不补假数据。
  const planeGrid = []
  for (let i = 0; i < planeRows.length; i += 2) {
    const left = planeRows[i]
    const right = planeRows[i + 1]
    planeGrid.push(right === undefined
      ? [left[0], left[1], '', '']
      : [left[0], left[1], right[0], right[1]])
  }

  const hits = (state.hits ?? []).map((hit) => ({
    title: clip(hit.title === undefined || hit.title === null ? '' : hit.title, 80),
    subtitle: `${planeLabel(hit.plane, caps?.locale)} · ${clip(String(hit.preview ?? '').replace(/\s+/g, ' '), 70)}`,
    trailing: '',
    icon: 'document',
    action: { id: 'open-hit', args: { id: String(hit.id ?? '') } },
  }))

  let resultNote
  if (state.searchError !== undefined) resultNote = `${w.searchFailed}：${state.searchError}`
  else if (state.query === '') resultNote = ''
  else if (state.searching === true) resultNote = `${w.searching}「${state.query}」…`
  else if (hitCountOf(state) === 0) resultNote = w.noHit
  else if (state.searchLoose === true) resultNote = w.hitCountLoose(hitCountOf(state), Number(state.searchTotal) || 0)
  else resultNote = w.hitCount(hitCountOf(state), Number(state.searchTotal) || 0)

  const vault = state.vault ?? { items: [], error: undefined, query: '', loaded: false }
  const keyword = String(vault.query ?? '').trim().toLowerCase()
  const matched = (vault.items ?? []).filter((item) => keyword === ''
    || String(item.ident).toLowerCase().includes(keyword)
    || String(item.purpose).toLowerCase().includes(keyword))
  const vaultRows = matched.slice(0, 50).map((item) => ({
    title: clip(item.ident, 80),
    subtitle: clip(item.purpose === '' ? w.none : item.purpose, 70),
    trailing: `${Number(item.bytes) || 0}B`,
    icon: 'wallet',
    action: { id: 'open-vault', args: { ident: String(item.ident) } },
  }))

  let vaultNote
  if (vault.error !== undefined) vaultNote = `${w.vaultUnavailable}：${vault.error}`
  else if (vault.loaded !== true) vaultNote = w.loading
  else if ((vault.items ?? []).length === 0) vaultNote = w.vaultEmpty
  else if (matched.length === 0) vaultNote = w.vaultNoMatch
  else vaultNote = w.vaultCount(Math.min(matched.length, 50), (vault.items ?? []).length)

  return {
    total,
    planeCount: overviewPlaneCount(state),
    planeRows,
    planeGrid,
    // 原来单独占一行的「平面数」，现在作为总数的说明文字，信息不减、行数减一
    planeSummary: `${overviewPlaneCount(state)} ${w.planesUnit}`,
    planePairs: planeRows.map(([label, value]) => ({ label, value })),
    query: state.query ?? '',
    hits,
    resultNote,
    searchLoose: state.searchLoose === true,
    detailEditing: state.detailEditing === true,
    // 只推当前这一页：整篇正文留在宿主内存里，不随每次刷新重发。
    // 一次 patch 上限 16 KB，七千字的正文单是它自己就吃掉大半预算。
    detailDraft: {
      title: state.detailDraft?.title ?? '',
      body: currentPageText(state),
      readWhen: state.detailDraft?.readWhen ?? '',
      purpose: state.detailDraft?.purpose ?? '',
      append: state.detailDraft?.append ?? '',
    },
    detailPage: Number(state.detailPage) || 0,
    detailPageCount: totalPages(state),
    draft: {
      plane: state.draft?.plane ?? 'explicit',
      title: state.draft?.title ?? '',
      body: state.draft?.body ?? '',
      readWhen: state.draft?.readWhen ?? '',
    },
    draftNote: state.draftNote ?? '',
    vaultQuery: vault.query ?? '',
    vaultRows,
    vaultNote,
    vaultDraft: {
      ident: state.vaultDraft?.ident ?? '',
      purpose: state.vaultDraft?.purpose ?? '',
      body: state.vaultDraft?.body ?? '',
    },
    vaultDraftNote: state.vaultDraftNote ?? '',
  }
}

const hitCountOf = (state) => (Array.isArray(state.hits) ? state.hits.length : 0)

/** 状态条一行，最多 24 字。 */
export function stripData(state, locale) {
  const w = words(locale)
  if (state.ok !== true) return { text: w.stripUnknown, icon: 'book', tone: 'warn' }
  const total = Number(state.total) || 0
  const planes = overviewPlaneCount(state)
  return { text: w.stripText(total, planes), icon: 'book' }
}

/** 读者用的语言，给面板外的地方（提示、结果）取词。 */
export { isEnglish }

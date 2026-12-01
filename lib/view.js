// 记忆库面板与保险箱面板的视图。结构只写一次，数值全部走绑定，
// 桥接推小差量而不是重新画整棵树。
//
// 详情页是一个整页视图：点一条记录后由 refresh 重画成详情，点「返回」再画回列表。
// 正文以字面量分块写进视图，因为 text 的值上限是 2000 字，绑定值没法分段，
// 而整段用绑定又会被上限截断。
import { PLANES } from './abook.js'
import { isEnglish, planeLabel, words } from './words.js'

const b = (path) => ({ $: `data.${path}` })

const overviewPlaneCount = (state) => PLANES.length + Number(state.hasCredentialPlane === true)

/** 一个字面量文本的最长长度，留出 8 层节点与 32KB 视图预算的余量。 */
const BLOCK_CHARS = 900
const MAX_BLOCKS = 12
const MAX_CHARS = 8000
const MAX_BYTES = 20_000

const clip = (text, max) => {
  const s = String(text ?? '')
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`
}

/**
 * 把正文切成若干块字面量文本：先按字数与字节数封顶，再按行切，
 * 最后限制块数。返回的 keptChars 是实际显示的字数，供详情页说明有没有被截。
 */
export function splitBody(raw) {
  const source = String(raw ?? '')
  let kept = ''
  let bytes = 0
  for (const ch of source) {
    const size = Buffer.byteLength(ch, 'utf8')
    if (kept.length >= MAX_CHARS || bytes + size > MAX_BYTES) break
    kept += ch
    bytes += size
  }
  const blocks = []
  let rest = kept
  while (rest.length > BLOCK_CHARS && blocks.length < MAX_BLOCKS) {
    // 优先切在换行之后，块与块拼起来仍等于原文；找不到合适位置就硬切。
    const at = rest.lastIndexOf('\n', BLOCK_CHARS)
    const cut = at >= BLOCK_CHARS / 2 ? at + 1 : BLOCK_CHARS
    blocks.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest !== '' && blocks.length < MAX_BLOCKS) blocks.push(rest)
  const shown = blocks.reduce((n, block) => n + block.length, 0)
  return { blocks, shown, total: source.length }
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
    style: { gap: 'L' },
    children: [
      // 一、分层计数
      { type: 'row', children: [
        { type: 'metric', label: w.total, value: b('total'), tone: 'info' },
        { type: 'metric', label: w.planes, value: b('planeCount') },
      ] },
      { type: 'table', columns: [w.writePlane, w.countOrStatus], rows: { $: 'data.planeRows' } },

      // 二、召回：关键词 + 结果，点一条进详情
      { type: 'divider' },
      { type: 'form', label: w.recall, submit: 'recall', submitLabel: w.recallBtn, children: [
        { type: 'textField', label: w.queryLabel, bind: 'data.query', placeholder: w.recallPlaceholder, maxLength: 120 },
      ] },
      { type: 'text', text: b('resultNote'), tone: 'muted' },
      { type: 'list', items: { $: 'data.hits' } },

      // 三、写入普通记忆（默认收起，避免面板太长）
      { type: 'divider' },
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
      ] },
      { type: 'text', text: b('draftNote'), tone: 'muted' },

      // 四、保险箱：独立平面，列表只带标识与用途，正文点开才解密
      { type: 'divider' },
      { type: 'text', text: w.vaultTitle, style: { size: 'subtitle', weight: 'semibold' } },
      { type: 'text', text: w.vaultHint, tone: 'muted' },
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
      ] },
      { type: 'text', text: b('vaultDraftNote'), tone: 'muted' },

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

  // 编辑态：把只读的字段换成可改的表单，并在底部给保存与取消。
  if (state.detailEditing === true && (caps?.components === undefined || caps.components.includes('form'))) {
    const dft = state.detailDraft ?? {}
    const fields = isVault
      ? [
          { type: 'textField', label: w.editPurpose, bind: 'data.detailDraft.purpose', placeholder: w.detailPurpose, maxLength: 200, value: dft.purpose ?? '' },
          { type: 'textField', label: w.editBody, bind: 'data.detailDraft.body', multiline: true, maxLines: 10, maxLength: 20000, value: dft.body ?? '' },
        ]
      : [
          { type: 'textField', label: w.editTitle, bind: 'data.detailDraft.title', maxLength: 160, required: true, minLength: 1, value: dft.title ?? '' },
          { type: 'textField', label: w.editBody, bind: 'data.detailDraft.body', multiline: true, maxLines: 10, maxLength: 20000, value: dft.body ?? '' },
          { type: 'textField', label: w.editReadWhen, bind: 'data.detailDraft.readWhen', maxLength: 200, value: dft.readWhen ?? '' },
        ]
    return {
      v: 2,
      type: 'stack',
      title: w.detailTitle,
      accent: 'teal',
      style: { gap: 'M' },
      children: [
        { type: 'text', text: isVault ? w.detailVaultKind : w.detailMemoryKind, tone: 'muted' },
        { type: 'form', submit: 'detail-save', submitLabel: w.detailSave, children: fields },
        { type: 'actions', items: [
          { label: w.detailCancel, action: 'detail-cancel', style: 'plain' },
        ] },
      ],
    }
  }

  const children = [
    { type: 'text', text: isVault ? w.detailVaultKind : w.detailMemoryKind, tone: 'muted' },
    { type: 'text', text: clip(d.title === '' ? '—' : d.title, 200), style: { size: 'title', weight: 'semibold' } },
    { type: 'keyValue', items: meta },
    { type: 'divider' },
  ]
  if (d.blocks.length === 0) children.push({ type: 'callout', text: w.bodyEmpty, tone: 'warn' })
  else for (const block of d.blocks) children.push({ type: 'text', text: block })
  if (d.shown < d.total) children.push({ type: 'callout', text: w.detailTruncated(d.shown, d.total), tone: 'info' })
  children.push({ type: 'actions', items: [
    { label: w.detailBack, action: 'detail-back', style: 'plain' },
    // 既然已经点进详情页，就该能就地改——不用退回去重写一条。
    ...(caps?.components === undefined || caps.components.includes('form')
      ? [{ label: w.detailEdit, icon: 'pencil', action: 'detail-edit', style: 'plain' }]
      : []),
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
    planePairs: planeRows.map(([label, value]) => ({ label, value })),
    query: state.query ?? '',
    hits,
    resultNote,
    detailEditing: state.detailEditing === true,
    detailDraft: {
      title: state.detailDraft?.title ?? '',
      body: state.detailDraft?.body ?? '',
      readWhen: state.detailDraft?.readWhen ?? '',
      purpose: state.detailDraft?.purpose ?? '',
    },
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

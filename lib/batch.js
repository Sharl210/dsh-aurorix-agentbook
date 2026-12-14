// 只调用六平面 memory 命令。旧 txn 是文件事务，不理解记录身份、修订号和墓碑。
import { randomBytes } from 'node:crypto'
import { PLANES } from './abook.js'
import { displayReadWhen, messageSource, withMessageSource } from './message-memory.js'

const ACTIONS = ['read', 'update', 'move', 'delete', 'restore']
const PROJECTIONS = ['ids', 'summary', 'content']
const MAX_PAGE = 20
const MAX_IDS = 500
const TTL = 10 * 60_000
const MAX_PLANS = 16
const plansByBackend = new WeakMap()

const patchSchema = {
  type: 'object', additionalProperties: false, minProperties: 1,
  properties: { title: { type: 'string' }, content: { type: 'string' }, read_when: { type: 'string' } },
}
export const BATCH_DESCRIPTION =
  '按用户明确要求批读或维护六个普通记忆平面，不含保险箱。指定 ids、plane 或 changes，禁止默认全库。' +
  '修改只预演，检查当前页后另调同一 action + apply:true + plan。逐条核对版本，非整批事务；' +
  '失败逐条报告，不自动回滚或重试。删除仅软删，可 restore。'
export const BATCH_PARAMETERS = {
  type: 'object', additionalProperties: false, required: ['action'],
  properties: {
    action: { type: 'string', enum: [...ACTIONS] },
    ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_IDS, uniqueItems: true, description: '完整记录 ID，按输入顺序分页。' },
    plane: { type: 'string', enum: [...PLANES], description: '单层筛选；与 ID 同给时严格核对归属。' },
    limit: { type: 'integer', minimum: 1, maximum: MAX_PAGE, description: '每次只处理一页，默认 8。' },
    offset: { type: 'integer', minimum: 0, description: '从 0 起；续页取上次结果的 next_offset，应用后以应用结果为准，可能仍是 0。' },
    projection: { type: 'string', enum: [...PROJECTIONS], description: 'read：仅身份、摘要（默认）、正文。truncated 标明截短字段，全文按 ID 单读。' },
    status: { type: 'string', enum: ['active', 'deleted'], description: 'read：按层默认 active，按 ID 默认不限。restore 自动选 deleted。' },
    set: { ...patchSchema, description: 'update：统一替换指定字段，正文为完整新值；与 changes 二选一。' },
    changes: {
      type: 'array', minItems: 1, maxItems: MAX_IDS, description: 'update：逐条给 id、set 和可选的已读 revision；不再传 ids。',
      items: { type: 'object', additionalProperties: false, required: ['id', 'set'], properties: {
        id: { type: 'string' }, revision: { type: 'integer', minimum: 1 }, set: patchSchema,
      } },
    },
    to_plane: { type: 'string', enum: [...PLANES], description: 'move 的目标层。' },
    apply: { type: 'boolean', description: '仅确认应用时传 true，且只传 action、apply、plan。' },
    plan: { type: 'string', description: '预演返回的单页一次性令牌，10 分钟内使用，重载后须重新预演。不是用户授权。' },
  },
}

function check(condition, message) {
  if (!condition) throw new Error(message)
}
function fields(value, allowed, label) {
  check(value && typeof value === 'object' && !Array.isArray(value), `${label} 必须是对象`)
  check(Object.keys(value).every(key => allowed.includes(key)), `${label} 有不适用于此操作的字段`)
}
function validId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(id) && !/^\d+$/.test(id)
}
function validatePatch(patch) {
  fields(patch, ['title', 'content', 'read_when'], 'set')
  check(Object.keys(patch).length, 'set 不能为空')
  for (const [key, text] of Object.entries(patch)) {
    check(typeof text === 'string' && text.isWellFormed() && !text.includes('\0'), `${key} 必须是有效文本`)
    if (key !== 'read_when') check(text.trim(), `${key} 不能为空`)
    if (key === 'title') check(!/[\r\n]/.test(text), '标题不能换行')
    if (key === 'read_when') check(!messageSource(text), '不能改写消息来源标识')
    if (key !== 'content') check(Buffer.byteLength(text) <= 16_384, `${key} 过长`)
  }
}

// 宿主在预演和应用两次调用时都按此动作核验人类授权。令牌绝不决定动作。
export function batchAction(args) {
  const action = args && Object.getOwnPropertyDescriptor(args, 'action')?.value
  check(ACTIONS.includes(action), 'action 必须是 read、update、move、delete 或 restore')
  return action
}

function validate(args, action) {
  const common = ['action', 'apply']
  check(!Object.hasOwn(args, 'apply') || typeof args.apply === 'boolean', 'apply 必须是布尔值')
  if (args.apply) {
    fields(args, [...common, 'plan'], '应用参数')
    check(action !== 'read' && typeof args.plan === 'string' && args.plan, '应用需要修改动作和预演 plan')
    return
  }
  const extra = { read: ['projection', 'status'], update: ['set', 'changes'], move: ['to_plane'] }
  fields(args, [...common, 'ids', 'plane', 'limit', 'offset', ...(extra[action] ?? [])], '批量参数')
  const { ids, plane, changes, set, to_plane, projection = 'summary', limit = 8, offset = 0 } = args
  check(Number.isSafeInteger(limit) && limit >= 1 && limit <= MAX_PAGE, `limit 应为 1–${MAX_PAGE}`)
  check(Number.isSafeInteger(offset) && offset >= 0, 'offset 应为非负整数')
  check(plane === undefined || PLANES.includes(plane), 'plane 只能是六个普通平面之一')
  check(ids !== undefined || changes !== undefined || plane !== undefined, '请明确指定 ids、changes 或 plane，不能默认操作全库')
  check(PROJECTIONS.includes(projection), 'projection 应为 ids、summary 或 content')
  check(args.status === undefined || ['active', 'deleted'].includes(args.status), 'status 应为 active 或 deleted')
  if (action === 'move') check(PLANES.includes(to_plane) && to_plane !== plane, 'to_plane 必须是不同的普通平面')
  if (action === 'update') {
    check(Buffer.byteLength(JSON.stringify(args)) <= 512 * 1024, '更新参数超过 512 KiB，请分段预演')
    if (changes === undefined) validatePatch(set)
    else check(set === undefined && ids === undefined, 'changes 不能与 set 或 ids 并用')
  }
  const selected = changes === undefined ? ids : changes
  if (selected !== undefined) {
    check(Array.isArray(selected) && selected.length > 0 && selected.length <= MAX_IDS, `请选择 1–${MAX_IDS} 个 ID`)
    const seen = new Set()
    for (const entry of selected) {
      if (changes !== undefined) {
        fields(entry, ['id', 'set', 'revision'], 'changes 条目')
        validatePatch(entry.set)
        check(entry.revision === undefined || (Number.isSafeInteger(entry.revision) && entry.revision > 0), 'revision 应为正整数')
      }
      const id = changes === undefined ? entry : entry.id
      check(validId(id) && !seen.has(id), '请传不重复的完整 ID，不接受路径、纯数字或空值')
      seen.add(id)
    }
  }
  const status = action === 'read' ? args.status ?? (selected ? undefined : 'active') : action === 'restore' ? 'deleted' : 'active'
  return { action, ids, changes, plane, status, limit, offset, set, projection, to_plane }
}

// 按 JSON 转义后的字节数截，保留完整 Unicode 字符，避免单条长文吃光整批输出。
function limitText(value, bytes) {
  let text = ''
  for (const char of value) {
    bytes -= Buffer.byteLength(JSON.stringify(char)) - 2
    if (bytes < 0) break
    text += char
  }
  return text
}
function putText(item, key, value, bytes) {
  check(typeof value === 'string', `记录缺少 ${key} 文本`)
  item[key] = limitText(value, bytes)
  if (value !== item[key]) (item.truncated ??= []).push(key)
}

async function memory(backend, argv, stdin) {
  const r = await backend.raw(['memory', ...argv, '--json'], { stdin })
  if (!r.ok || !r.json || r.json.error) {
    const reason = r.json?.error?.message || r.reason || r.stderr || `后端未返回有效 JSON（${r.code}）`
    throw new Error(limitText(String(reason), 300))
  }
  return r.json
}

function identity(record, id, plane, status) {
  check(validId(id) && record?.id === id, '后端返回的记录 ID 不匹配，请用当前完整 ID')
  check(PLANES.includes(record.plane) && (!plane || record.plane === plane), '记录不在指定普通平面')
  check(['active', 'deleted'].includes(record.status) && (!status || record.status === status), '记录状态不符合请求')
  // list 和 delete/restore 给字符串，read/update 给数字。只接受规范正整数。
  check(['string', 'number'].includes(typeof record.revision), '记录 revision 无效')
  const revision = Number(record.revision)
  check(Number.isSafeInteger(revision) && revision > 0 && String(revision) === String(record.revision), '记录 revision 无效')
  return { id, plane: record.plane, status: record.status, revision }
}

async function list(backend, plane, status, limit, offset, full) {
  const page = await memory(backend, ['list', `--plane=${plane}`, `--status=${status}`, `--limit=${limit}`, `--offset=${offset}`, ...(full ? ['--full'] : [])])
  const { total, items } = page
  check(Number.isSafeInteger(total) && total >= 0 && page.offset === Math.min(offset, total) && page.limit === limit &&
    Array.isArray(items) && items.length === Math.min(limit, total - page.offset), '后端分页不完整，请重新预演')
  return page
}

// 旧 CLI 按物理目录列，原层和墓碑都可能存软删记录；新 CLI 按逻辑平面列，
// 会与墓碑页重叠。先合并摘要，按完整 ID 去重后再分页，不能按当前页长度猜版本。
async function deletedPage(backend, { plane, offset, limit, projection }) {
  const revisions = new Map()
  const items = []
  for (const directory of [plane, 'tombstones']) {
    for (let start = 0, count; ; ) {
      const page = await list(backend, directory, 'deleted', 200, start, false)
      count ??= page.total
      check(count === page.total, '回收站有变化，请重新预演')
      for (const record of page.items) {
        if (directory === 'tombstones' && record.plane !== plane) continue
        const { id, revision } = identity(record, record.id, plane, 'deleted')
        if (revisions.has(id)) {
          check(directory === 'tombstones' && revisions.get(id) === revision, '回收站 ID 重复或修订冲突，请重新核对')
          continue
        }
        if (revisions.size >= offset && items.length < limit) {
          items.push({ id, record: projection === 'content' ? undefined : record })
        }
        revisions.set(id, revision)
      }
      start += page.items.length
      if (start >= count) break
    }
  }
  return { items, offset: Math.min(offset, revisions.size), total: revisions.size }
}

async function selectPage(backend, request) {
  const { action, plane, ids, changes, status, offset, limit, projection } = request
  if (ids || changes) {
    const selected = ids ?? changes
    const items = selected.slice(offset, offset + limit).map(entry => changes ? entry : { id: entry })
    return { items, total: selected.length, offset: Math.min(offset, selected.length) }
  }
  if (status === 'deleted') return deletedPage(backend, request)
  const full = projection === 'content' || action === 'update' || action === 'move'
  const page = await list(backend, plane, status, limit, offset, full)
  const items = page.items.map(record => ({ id: record.id, record }))
  check(items.every(item => validId(item.id)) && new Set(items.map(item => item.id)).size === items.length, '后端返回无效或重复 ID')
  return { items, offset: page.offset, total: page.total }
}

function project(record, item, projection, size) {
  if (projection === 'ids') return item
  putText(item, 'title', record.title, 192)
  if (projection === 'content') {
    putText(item, 'read_when', displayReadWhen(record.read_when ?? ''), 192)
    putText(item, 'content', record.content, Math.floor(12_000 / size))
  } else {
    putText(item, 'preview', record.preview ?? record.content ?? '', 300)
  }
  return item
}

function prepare(record, item, request, entry) {
  check(item.revision < Number.MAX_SAFE_INTEGER, '记录修订号超出安全范围')
  check(entry.revision === undefined || item.revision === entry.revision, '预演前 revision 已冲突，请重读')
  const next = { ...item, revision: item.revision + 1 }
  const patch = {}
  switch (request.action) {
    case 'move':
      check(record.source !== 'legacy_migration', '旧迁移记录不能直接跨层移动')
      check(record.plane !== request.to_plane, '已在目标平面')
      next.plane = request.to_plane
      break
    case 'delete': next.status = 'deleted'; break
    case 'restore': next.status = 'active'; break
    case 'update':
      for (const [key, text] of Object.entries(entry.set ?? request.set)) {
        const value = key === 'read_when' ? withMessageSource(record.read_when, text) : text
        if (record.source === 'legacy_migration' && key === 'read_when') check(!/[\r\n]/.test(value), '旧迁移记录的读时机不能换行')
        if (record[key] !== value) patch[key] = value
      }
      break
  }
  return { before: item, next, patch }
}

function preview(job, title, action) {
  const item = { ...job.before, result: 'planned' }
  putText(item, 'title', title, 192)
  if (action === 'move') item.to_plane = job.next.plane
  if (action === 'update') {
    item.fields = Object.keys(job.patch)
    if (!item.fields.length) item.result = 'unchanged'
    if (job.patch.title !== undefined) putText(item, 'new_title', job.patch.title, 192)
    if (job.patch.content !== undefined) item.content_bytes = Buffer.byteLength(job.patch.content)
  }
  return item
}

function rememberPlan(backend, sessionId, data) {
  let plans = plansByBackend.get(backend)
  if (!plans) plansByBackend.set(backend, plans = new Map())
  if (plans.size >= MAX_PLANS) {
    const oldest = plans.keys().next().value
    clearTimeout(plans.get(oldest).timer)
    plans.delete(oldest)
  }
  const plan = randomBytes(16).toString('base64url')
  const expires = Date.now() + TTL
  const timer = setTimeout(() => plans.delete(plan), TTL).unref()
  plans.set(plan, { ...data, root: backend.root, sessionId, expires, timer })
  return { plan, expires_at: new Date(expires).toISOString() }
}

function takePlan(backend, sessionId, action, token) {
  const plans = plansByBackend.get(backend)
  const plan = plans?.get(token)
  check(plan && plan.action === action && plan.root === backend.root && plan.sessionId === sessionId && Date.now() < plan.expires,
    'plan 无效、过期、已用或与当前操作不符，请重新预演')
  // 首个 await 前消费，避免重入。失败时也不自动重放。
  plans.delete(token)
  clearTimeout(plan.timer)
  return plan
}

function failure(id, error, result = 'failed') {
  return { id, result, reason: limitText(String(error?.message ?? error), 300) }
}

async function commit(backend, action, { before, next, patch }) {
  const { id, revision } = before
  const argv = [action === 'move' ? 'move-plane' : action, `--id=${id}`, `--expect-revision=${revision}`]
  if (action === 'move') argv.push(`--to-plane=${next.plane}`)
  // 用 --key=value 让以短横线开头的文字也只能是值。正文永远走 stdin。
  if (patch.title !== undefined) argv.push(`--title=${patch.title}`)
  if (patch.read_when !== undefined) argv.push(`--read-when=${patch.read_when}`)
  if (patch.content !== undefined) argv.push('--stdin')
  try {
    const written = await memory(backend, argv, patch.content)
    const ack = identity(written, id, next.plane, next.status)
    check(ack.revision === next.revision, '写入回执修订号不符')
    const record = await memory(backend, ['read', `--id=${id}`])
    const actual = identity(record, id, next.plane, next.status)
    check(actual.revision === next.revision && Object.entries(patch).every(([key, value]) => record[key] === value), '写入后回读不一致')
    return { ...actual, result: 'applied', expected_revision: revision, ...(action === 'move' ? { from_plane: before.plane } : {}) }
  } catch (error) {
    const result = /revision 冲突/.test(error.message) ? 'conflict' : 'unknown'
    return { ...failure(id, error, result), expected_revision: revision }
  }
}

async function applyPage(backend, plan, signal) {
  const { action, jobs, offset, total, byPlane } = plan
  const items = []
  let uncertain = false
  for (const job of jobs) {
    if (uncertain || signal?.aborted) items.push({ id: job.before.id, result: 'not_attempted' })
    else if (action === 'update' && !Object.keys(job.patch).length) items.push({ ...job.before, result: 'unchanged' })
    else {
      const item = await commit(backend, action, job)
      uncertain = item.result === 'unknown'
      items.push(item)
    }
  }
  const changed = items.filter(item => item.result === 'applied').length
  const failed = items.filter(item => !['applied', 'unchanged'].includes(item.result)).length
  // 记录离开来源集合时，下一页从原位置开始，否则会跳过一整页。
  const end = offset + items.length
  const next_offset = end >= total || (byPlane && failed) ? null : end - (byPlane && action !== 'update' ? changed : 0)
  const result = { ok: !failed, action, apply: true, changed, failed, offset, total, next_offset, items }
  if (failed) result.hint = '未自动回滚。先按 ID 核对冲突、未知或未尝试项，再重新选择并预演。'
  return result
}

/** 只在宿主完成本次动作的授权检查后调用。sessionId 来自宿主，不接受模型传入。 */
function withinScope(scope, plane, action, destination) {
  if (!scope) return
  const lower = ['rules', 'long_term', 'episodic']
  if (scope.lowerOnly) check(lower.includes(plane), '本次操作仅限下三层')
  if (scope.planes) check(scope.planes.includes(plane), '记录不在用户指定的来源层')
  if (scope.moveTo) check(action === 'move' && scope.moveTo === destination, '转层目的地与用户要求不符')
  else if (scope.lowerOnly && action === 'move') check(lower.includes(destination), '本次整理不能移入常驻层')
}

// 以真实记录归属核对授权，不只看模型给的 plane。应用时再验一次。
export async function runBatch(backend, args, sessionId, auth) {
  const action = batchAction(args)
  const input = structuredClone(args)
  check(batchAction(input) === action, '批量动作不一致')
  const request = validate(input, action)
  if (action !== 'read') check(typeof sessionId === 'string' && sessionId.trim(), '批量维护需要宿主提供会话标识')
  const scope = auth?.scope
  if (input.apply) {
    const plan = takePlan(backend, sessionId, action, input.plan)
    check(plan.messageId === scope?.messageId, '用户消息已变化，请重新预演')
    for (const job of plan.jobs) withinScope(scope, job.before.plane, action, job.next.plane)
    if (scope?.single) check(!plan.byPlane && plan.total === 1 && auth.claim(), '单条授权已用或超出范围')
    return applyPage(backend, plan, auth?.signal)
  }
  if (scope?.single) check((request.ids ?? request.changes)?.length === 1, '仅授权单条，请指定一个完整 ID')
  if (scope && request.plane) withinScope(scope, request.plane, action, request.to_plane)
  const page = await selectPage(backend, request)
  const { offset, total } = page
  const items = []
  const jobs = []
  for (const entry of page.items) {
    try {
      const record = entry.record ?? await memory(backend, ['read', `--id=${entry.id}`])
      const item = identity(record, entry.id, request.plane, request.status)
      withinScope(scope, item.plane, action, request.to_plane)
      if (action === 'read') items.push(project(record, item, request.projection, page.items.length))
      else {
        const job = prepare(record, item, request, entry)
        items.push(preview(job, record.title, action))
        jobs.push(job)
      }
    } catch (error) {
      items.push(failure(entry.id, error))
    }
  }
  const failed = items.filter(item => item.result === 'failed').length
  const end = offset + items.length
  const result = { ok: !failed, action, apply: false, changed: 0, failed, offset, total, next_offset: end < total ? end : null, items }
  if (action !== 'read' && failed) result.hint = '预演有失败，本页未生成 plan。请核对后重选。'
  else if (items.some(item => item.result === 'planned')) {
    const byPlane = !request.ids && !request.changes
    Object.assign(result, rememberPlan(backend, sessionId, { action, offset, total, byPlane, jobs, messageId: scope?.messageId }))
  }
  return result
}

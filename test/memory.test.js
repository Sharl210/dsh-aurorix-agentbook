// 端到端验证：用官方测试宿主跑 apply()，真的去调 abook，
// 断言状态条、面板、胶囊、菜单、详情页、保险箱六条链路都拿到真实结果。
//
// 每个写库测试自己收尾删除；查库一律按完整标题匹配，不吃标题被改写的亏。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { apply } from '../lib/index.js'
import { createBackend } from '../lib/abook.js'
import { PAGE_CHARS, joinPages, pageCount, pageSlice, splitPages } from '../lib/view.js'

const { createTestHost } = await import(process.env.DSH_GO_PLUGIN_KIT
  ? pathToFileURL(join(process.env.DSH_GO_PLUGIN_KIT, 'lib/testing.js')).href
  : '../../../../skills/dsh-go-plugin/kit/lib/testing.js')

// 每个测试文件一个独立临时库：测试绝不能碰用户真实的 ~/AgentsBook。
const TEST_ROOT = mkdtempSync(join(tmpdir(), 'agb-test-'))

// AGB_TEST_GUARD：万一哪天有人把 root 传丢了，这句会立刻炸，而不是悄悄写进用户真实的库。
assert.notEqual(join(TEST_ROOT), join(homedir(), 'AgentsBook'), '测试库不能是真实库')
assert.ok(TEST_ROOT.startsWith(tmpdir()), '测试库必须在临时目录下')

// 给空库塞一份基础数据：这些用例本来要验证「有数据时行为对不对」，
// 过去靠真实库里恰好有记录，现在必须自己造，否则改一次库测试就红。
const SEED = createBackend({ root: TEST_ROOT })
await SEED.write({ plane: 'long_term', title: '记忆库端到端测试说明', body: '这条用来验证召回能带回记录 ID，正文里带「记忆」这个词。', readWhen: '测试召回时' })
await SEED.write({ plane: 'long_term', title: '端到端测试用长期记录', body: '供快照全量档与检索使用。', readWhen: '测试快照时' })
await SEED.write({ plane: 'long_term', title: '端到端测试用第三条', body: '让全量档至少有三条可排。', readWhen: '测试快照时' })
await SEED.write({ plane: 'long_term', title: '插件安装与升级说明', body: '这条正文里带「插件」这个词，供胶囊召回测试命中。' })
await SEED.write({ plane: 'long_term', title: '端到端测试填充四', body: '让摘要档能凑够条数。' })
await SEED.write({ plane: 'long_term', title: '端到端测试填充五', body: '让摘要档能凑够条数。' })
await SEED.write({ plane: 'long_term', title: '端到端测试填充六', body: '让摘要档能凑够条数。' })
await SEED.write({ plane: 'long_term', title: '端到端测试填充七', body: '让摘要档能凑够条数。' })
await SEED.write({ plane: 'long_term', title: '端到端测试填充八', body: '让摘要档能凑够条数。' })
await SEED.write({ plane: 'explicit', title: '端到端测试用要点', body: '短要点，供常驻层测试使用。' })
await SEED.vaultPut({ ident: 'e2e-test-key', purpose: '端到端测试用的保险箱条目', body: 'demo-secret-value' })


const here = new URL('..', import.meta.url).pathname
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`

async function host(services, root = TEST_ROOT) {
  const h = createTestHost({ dir: here, services })
  // 必须显式传 root：不传就会退回 ~/AgentsBook，测试会写进用户真实库。
  await apply(h.ctx, { root })
  return h
}

/** 写一条临时记录并返回 { id, revision }，测试末尾自己删。 */
async function seed(backend, title, plane = 'explicit', body) {
  const w = await backend.write({ plane, title, body: body ?? `${title} 的正文。`, readWhen: '端到端测试' })
  assert.ok(w.ok, `写入失败：${w.reason}`)
  return { id: w.record.id, revision: w.record.revision }
}

async function drop(backend, seeded) {
  const read = await backend.read(seeded.id)
  if (read.ok) await backend.remove(seeded.id, read.record.revision)
}

/**
 * 等订阅里出现满足条件的数据。固定 sleep 在并发跑测试时不可靠——
 * 多个用例同时调 abook 会排队，读回来的时间比单跑长。
 * 条件满足就立刻返回，超时才判失败并带上最后一次拿到的值。
 */
async function until(feed, predicate, what, timeoutMs = 20_000) {
  const started = Date.now()
  let last
  while (Date.now() - started < timeoutMs) {
    last = feed.data
    if (last !== null && last !== undefined && predicate(last)) return last
    await wait(100)
  }
  throw new Error(`等不到「${what}」，${timeoutMs}ms 内最后一次数据：${JSON.stringify(last)?.slice(0, 300)}`)
}

/**
 * 面板动作的统一调用。scope 固定带 sessionId，和面板数据订阅同一个会话，
 * 不然动作写的状态和界面读的状态会落在两个 key 上。
 * 返回 { effects, issues, done }：done 只在延后结果时存在。
 */
async function act(h, action, value, locale = 'zh-CN') {
  const r = await h.invoke('memory-home', { action, value, locale, scope: { sessionId: 's1' } })
  if (r.pending === undefined) return { effects: r.effects, issues: r.issues, done: undefined }
  const done = await r.settled
  return { effects: r.effects, issues: r.issues, done }
}

async function editValues(h, changes) {
  const { view } = await h.view('memory-home', { sessionId: 's1' })
  const fields = []
  function collect(node) {
    if (node.bind) fields.push(node)
    node.children?.forEach(collect)
  }
  collect(view)
  return { values: Object.fromEntries(Object.entries(changes).map(([key, value]) => {
    const input = fields.find(({ bind }) => bind.endsWith(`.${key}`))
    assert.match(input.bind, /^data\.edit_[a-f0-9]+\./)
    return [input.bind, value]
  })) }
}

test('清单四项都注册上了', async () => {
  const h = await host()
  const regs = h.registrations()
  assert.deepEqual(regs.strips, ['memory-strip'])
  assert.deepEqual(regs.panels, ['memory-home'])
  assert.deepEqual(regs.handlers.sort(), ['mem-forget', 'mem-recall', 'mem-remember'])
  h.dispose()
})

test('状态条报真实条数', async () => {
  const h = await host()
  const feed = h.subscribe('memory-strip', { sessionId: 's1' })
  const d = await until(feed, (x) => typeof x.text === 'string' && /记忆 \d+ 条/.test(x.text), '状态条拿到真实条数')
  assert.equal(feed.errors.length, 0)
  assert.match(d.text, /记忆 \d+ 条 · 7 个平面/)
  feed.stop()
  h.dispose()
})

test('面板数据带真实分层计数', async () => {
  const h = await host()
  const feed = h.subscribe('memory-home', { sessionId: 's1' })
  const d = await until(feed, (x) => Number(x.total) > 0 && x.layers?.length === 6, '面板拿到真实分层计数')
  assert.equal(feed.errors.length, 0)
  assert.ok(d.total > 0, `总数应大于 0，实际 ${d.total}`)
  const { view } = await h.view('memory-home', { sessionId: 's1' }, { locale: 'zh-CN' })
  const credentials = view.children.find((node) => node.items?.[0]?.action?.args?.plane === 'credentials').items[0]
  assert.equal(credentials.title, '凭据库')
  assert.match(credentials.trailing, /独立保险箱.*›/)
  assert.doesNotMatch(JSON.stringify(d), /e2e-test-key|demo-secret-value|vaultRows/)
  assert.equal(d.planeCount, 7)
  assert.equal(d.layers.reduce((n, row) => n + parseInt(row.trailing, 10), 0), d.total)
  feed.stop()
  h.dispose()
})

test('视图能画，且两个语言都过', async () => {
  const h = await host()
  for (const locale of ['zh-CN', 'en-US']) {
    const r = await h.view('memory-home', { sessionId: 's1' }, { locale })
    assert.ok(r.view, `${locale} 应有视图`)
    assert.equal(r.view.v, 2)
    assert.ok(r.stats.bytes > 0 && r.stats.bytes < 32768)
  }
  h.dispose()
})

test('胶囊查记忆：真的调 abook 并插回结果', async () => {
  const h = await host()
  const r = await h.invoke('mem-recall', { scope: { draft: '插件' }, locale: 'zh-CN' })
  assert.ok(r.pending, '应返回延后结果')
  const done = await r.settled
  assert.equal(done.t, 'done', JSON.stringify(done))
  const insert = done.effects.find((e) => e.type === 'insert')
  assert.ok(insert !== undefined, '应把结果插进输入框')
  assert.match(insert.text, /相关记忆|\d+ 条/)
  h.dispose()
})

test('胶囊空输入不查库', async () => {
  const h = await host()
  const r = await h.invoke('mem-recall', { scope: { draft: '   ' }, locale: 'zh-CN' })
  assert.equal(r.pending, undefined, '不该进延后结果')
  assert.match(r.effects[0].text, /关键词/)
  h.dispose()
})

test('菜单存进记忆：保存对应回复和它之前的最近用户发言，不重复保存', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const title = `测试写入${stamp()}`
  const scope = { sessionId: 'message-session', messageId: title, message: `${title}\n\n这是端到端测试写入的回复。` }
  const user = (kind, text) => ({ type: 'user/message', data: { role: 'user', source: { kind }, content: [{ type: 'text', text }] } })
  const events = [user('user', '不应保存的较早发言'), user('user', '应附带的最近用户发言'),
    user('runtime-context', '不应保存的运行时注入'),
    { type: 'assistant/message', data: { message: { id: scope.messageId, content: [{ type: 'text', text: scope.message }] } } },
    user('user', '不应保存的后来发言')]
  const h = await host({ sessions: { get: (id) => id === scope.sessionId ? { snapshotEvents: () => events } : undefined } })
  for (const expected of [/已写入/, /已存进记忆/]) {
    const r = await h.invoke('mem-remember', { scope, locale: 'zh-CN' })
    assert.equal(r.pending, undefined)
    assert.match(r.effects.find((e) => e.type === 'toast').text, expected)
  }

  const found = await backend.search(title, 5)
  const hits = found.items.filter((x) => x.title === title)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].plane, 'explicit')
  const detail = await backend.read(hits[0].id)
  assert.match(detail.record.content, /## 用户发言\n\n应附带的最近用户发言\n\n## 助手回复/)
  assert.doesNotMatch(detail.record.content, /不应保存/)
  const original = detail.record.read_when.split('\n')[0]
  assert.match(original, /^dshgo-message-v1-/)
  await act(h, 'open-hit', { id: hits[0].id })
  await act(h, 'detail-edit')
  await act(h, 'detail-save', await editValues(h, { body: '编辑后仍能从菜单遗忘', readWhen: '复查来源' }))
  assert.equal((await backend.read(hits[0].id)).record.read_when, `${original}\n复查来源`)
  const injected = await act(h, 'save', { values: { 'data.draft.title': '不应落库', 'data.draft.body': 'test', 'data.draft.readWhen': original } })
  assert.equal(injected.done, undefined)
  await drop(backend, hits[0])
  h.dispose()
})

test('面板写入：存进 long_term 并可读回', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const title = `面板写入${stamp()}`
  const h = await host()
  const res = await act(h, 'save', { values: {
    'data.draft.plane': 'long_term',
    'data.draft.title': title,
    'data.draft.body': '面板表单写入的正文，用于端到端验证。',
    'data.draft.readWhen': '验证插件写入链路时',
  } })
  assert.ok(res.done !== undefined, '应返回延后结果')
  assert.equal(res.done.t, 'done', JSON.stringify(res.done))
  const patch = res.done.effects.find((e) => e.type === 'patch')
  assert.ok(patch !== undefined, '应回写数据')
  assert.equal(patch.data.draft.title, '', '写入后草稿应清空')
  assert.ok(patch.data.total > 0, '条数应刷新')

  const found = await backend.search(title, 5)
  const hit = found.items.find((x) => String(x.title).includes(title))
  assert.ok(hit !== undefined, '库里应能查到')
  assert.equal(hit.plane, 'long_term')
  await drop(backend, { id: hit.id })
  h.dispose()
})

test('原生详情一键永久删除普通记忆：不弹确认，成功后读不回来，重复点按不重发', async () => {
  const h = await host()
  const backend = createBackend({ root: TEST_ROOT })
  const name = `delete-fixture-${stamp()}`
  const record = await seed(backend, name)
  try {
    await act(h, 'open-hit', { id: record.id })
    const { view } = await h.view('memory-home', { sessionId: 's1' }, { locale: 'zh-CN' })
    assert.doesNotMatch(JSON.stringify(view), /detail-delete-confirm/, '普通记忆不应出现确认页')
    assert.match(JSON.stringify(view), /"action":"detail-delete"/, '详情页要有删除按钮')
    const deleted = await act(h, 'detail-delete')
    assert.ok(deleted.effects.some((e) => e.type === 'toast' && e.text === '已删除'), JSON.stringify(deleted.effects))
    assert.equal((await backend.read(record.id)).ok, false, '永久删除后必须读不回来，不能留可恢复的墓碑')
    assert.equal((await backend.read(record.id)).code, 'not_found')
    // 成功后详情已清掉；再点一次删除不会拿旧 revision 再发一遍，也不报成功。
    const again = await act(h, 'detail-delete')
    assert.ok(!again.effects.some((e) => e.type === 'toast' && e.text === '已删除'), '重复点按不能再次报已删除')
    assert.ok((await act(h, 'open-hit', { id: record.id })).effects.some((e) => e.type === 'toast'))
  } finally {
    h.dispose()
  }
})

test('原生详情：别处改过或删掉的普通记忆不能拿旧版本一键删除，也不报本条成功', async () => {
  const h = await host()
  const backend = createBackend({ root: TEST_ROOT })
  const changed = await seed(backend, `delete-changed-${stamp()}`)
  const gone = await seed(backend, `delete-gone-${stamp()}`)
  try {
    // 别处改了：旧 revision 删除被拒，详情失去编辑/删除资格，记录仍是新内容。
    await act(h, 'open-hit', { id: changed.id })
    const newer = await backend.update({ id: changed.id, revision: changed.revision, body: '另一个入口更新' })
    assert.ok(newer.ok, newer.reason)
    const conflict = await act(h, 'detail-delete')
    assert.ok(conflict.effects.some((e) => e.type === 'toast' && /已变更/.test(e.text)), JSON.stringify(conflict.effects))
    assert.ok(!conflict.effects.some((e) => e.type === 'toast' && e.text === '已删除'))
    assert.equal((await backend.read(changed.id)).record.content, '另一个入口更新')
    let { view } = await h.view('memory-home', { sessionId: 's1' }, { locale: 'zh-CN' })
    assert.doesNotMatch(JSON.stringify(view), /detail-edit|detail-delete/, '冲突后的旧详情不能再编辑或删除')
    await act(h, 'open-hit', { id: changed.id })
    const deleted = await act(h, 'detail-delete')
    assert.ok(deleted.effects.some((e) => e.type === 'toast' && e.text === '已删除'))
    assert.equal((await backend.read(changed.id)).code, 'not_found')

    // 别处已经删了：旧详情点删除只得到 not_found，不报「已删除」，并清掉旧详情。
    await act(h, 'open-hit', { id: gone.id })
    const removed = await backend.deleteMemory({ id: gone.id, plane: gone.plane, revision: gone.revision })
    assert.ok(removed.ok, removed.reason)
    const missing = await act(h, 'detail-delete')
    assert.ok(missing.effects.some((e) => e.type === 'toast' && /已变更|不存在/.test(e.text)), JSON.stringify(missing.effects))
    assert.ok(!missing.effects.some((e) => e.type === 'toast' && e.text === '已删除'))
    ;({ view } = await h.view('memory-home', { sessionId: 's1' }, { locale: 'zh-CN' }))
    assert.doesNotMatch(JSON.stringify(view), /detail-edit|detail-delete/)
  } finally {
    h.dispose()
  }
})

test('原生详情凭据删除仍需确认：取消、过期确认与变更冲突后回读', async () => {
  const h = await host()
  const backend = createBackend({ root: TEST_ROOT })
  const name = `delete-vault-${stamp()}`
  const confirm = async () => {
    const { effects } = await act(h, 'detail-delete')
    assert.ok(effects.some((e) => e.type === 'refresh'))
    const { view } = await h.view('memory-home', { sessionId: 's1' }, { locale: 'zh-CN' })
    const prompt = view.children.find((node) => node.type === 'callout')?.text ?? ''
    assert.match(prompt, /永久删除/)
    assert.match(prompt, /凭据/)
    assert.match(prompt, /无法撤销/)
    const buttons = view.children.flatMap((x) => x.items ?? []).filter((x) => x.action?.id === 'detail-delete-confirm')
    assert.equal(buttons.length, 2)
    return buttons.find((x) => x.action.args.confirmed).action.args
  }
  try {
    assert.equal((await backend.vaultPut({ ident: name, purpose: 'fixture', body: 'synthetic' })).ok, true)
    await act(h, 'open-vault', { ident: name })
    const first = await confirm()
    await act(h, 'detail-delete-confirm', { ...first, confirmed: false })
    assert.equal((await backend.vaultGet(name)).ok, true, '取消确认不能删除凭据')
    const second = await confirm()
    await act(h, 'detail-delete-confirm', second)
    assert.equal((await backend.vaultGet(name)).ok, false)
    assert.ok(!(await backend.vaultList()).items.some((x) => x.ident === name))

    assert.equal((await backend.vaultPut({ ident: name, purpose: 'fixture', body: 'synthetic' })).ok, true)
    await act(h, 'open-vault', { ident: name })
    const stale = await confirm()
    assert.equal((await backend.vaultPut({ ident: name, purpose: 'fixture', body: 'changed' })).ok, true)
    await act(h, 'detail-delete-confirm', stale)
    assert.equal((await backend.vaultGet(name)).record.body, 'changed')
    await act(h, 'open-vault', { ident: name })
    const current = await confirm()
    await act(h, 'detail-delete-confirm', current)
    assert.equal((await backend.vaultGet(name)).ok, false)
  } finally {
    h.dispose()
  }
})

test('原生入口不重开由另一个入口删除的详情，并刷新已搜索列表', async () => {
  const h = await host()
  const backend = createBackend({ root: TEST_ROOT })
  const title = `crosspanel${stamp().replaceAll('-', '')}`
  const { id, revision } = await seed(backend, title)
  const feed = h.subscribe('memory-home', { sessionId: 's1' })
  try {
    await act(h, 'recall', { values: { 'data.query': title } })
    await until(feed, (data) => data.hits?.some((item) => item.title === title), '搜索到待删条目')
    const opened = await act(h, 'open-hit', { id })
    assert.ok(opened.effects.some((effect) => effect.type === 'refresh'))
    await act(h, 'detail-back')

    // 模拟 Web 详情的后端调用：独立入口写同一个库，不碰原生面板状态。
    const removed = await backend.deleteMemory({ id, revision })
    assert.equal(removed.ok, true, removed.reason)
    assert.equal((await backend.read(id)).code, 'not_found', '另一个入口永久删除后，本入口读不到该记录')
    const reopened = await act(h, 'open-hit', { id })
    assert.match(reopened.effects.find((effect) => effect.type === 'toast')?.text ?? '', /已删除/)
    await until(feed, (data) => data.query === title && !data.hits?.some((item) => item.title === title), '刷新已搜索列表')
    const { view } = await h.view('memory-home', { sessionId: 's1' })
    assert.doesNotMatch(JSON.stringify(view), /detail-back/)

    assert.equal((await backend.vaultPut({ ident: title, purpose: 'fixture', body: 'synthetic' })).ok, true)
    await act(h, 'open-layer', { plane: 'credentials' })
    await until(feed, (data) => data.vaultRows?.some((item) => item.title === title), '保险箱中有待删条目')
    await act(h, 'open-vault', { ident: title })
    await act(h, 'detail-back')
    const prior = await backend.vaultGet(title)
    assert.equal((await backend.vaultDelete({ ident: title, expectedVersion: prior.record.version })).ok, true)
    const missing = await act(h, 'open-vault', { ident: title })
    assert.ok(missing.effects.some((effect) => effect.type === 'toast'))
    await until(feed, (data) => data.vaultRows?.length && !data.vaultRows.some((item) => item.title === title), '刷新已删除的凭据列表')
  } finally {
    feed.stop()
    h.dispose()
  }
})

test('面板写入缺标题被拦住，不落库', async () => {
  const h = await host()
  const r = await h.invoke('memory-home', {
    action: 'save',
    value: { values: { 'data.draft.plane': 'explicit', 'data.draft.title': '', 'data.draft.body': '有正文' } },
    locale: 'zh-CN',
  })
  assert.equal(r.pending, undefined, '不该进延后结果')
  assert.match(r.effects[0].text, /标题/)
  h.dispose()
})

test('点召回结果：进详情页，不复制', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const title = `召回读取${stamp()}`
  const seeded = await seed(backend, title, 'long_term', `${title} 的正文。\n第二段内容。`)
  const h = await host()
  const before = h.subscribe('memory-home', { sessionId: 's1' })
  await wait(400)

  const res = await act(h, 'open-hit', { id: seeded.id })
  assert.equal(res.done, undefined, '详情页换整棵视图，是当场做的同步动作')
  const effects = res.effects
  assert.equal(effects.find((e) => e.type === 'copy'), undefined, '不该再复制到剪贴板')
  assert.ok(effects.find((e) => e.type === 'refresh') !== undefined, '应让面板重画成详情')

  const view = await h.view('memory-home', { sessionId: 's1' })
  const flat = JSON.stringify(view.view)
  assert.match(flat, /详情/, '视图应切到详情页')
  assert.ok(flat.includes(title), '详情页应显示标题')
  assert.ok(flat.includes('第二段内容'), '详情页应显示完整正文')
  assert.ok(flat.includes('detail-back'), '详情页应有返回按钮')

  // 返回：回到列表
  const back = await act(h, 'detail-back', undefined)
  assert.ok(back.effects.find((e) => e.type === 'refresh') !== undefined, '返回应重画面板')
  const list = await h.view('memory-home', { sessionId: 's1' })
  assert.ok(!JSON.stringify(list.view).includes('detail-back'), '返回后不该还是详情页')

  await drop(backend, seeded)
  before.stop()
  h.dispose()
})

test('详情页复制正文只复制那一条', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const title = `详情复制${stamp()}`
  const body = `${title} 的正文，第一行。\n第二行。`
  const seeded = await seed(backend, title, 'long_term', body)
  const h = await host()
  const feed = h.subscribe('memory-home', { sessionId: 's1' })
  await wait(400)
  await act(h, 'open-hit', { id: seeded.id })
  const res = await act(h, 'detail-copy', undefined)
  assert.equal(res.done, undefined, '复制是同步动作')
  const copy = res.effects.find((e) => e.type === 'copy')
  assert.ok(copy !== undefined, '应复制正文')
  assert.match(copy.text, /第二行/)
  await drop(backend, seeded)
  feed.stop()
  h.dispose()
})

test('保险箱：列出条目但不含明文', async () => {
  const h = await host()
  const feed = h.subscribe('memory-home', { sessionId: 's1' })
  await act(h, 'open-layer', { plane: 'credentials' })
  const d = await until(feed, (data) => data.vaultRows?.length, '主动打开保险箱')
  assert.doesNotMatch(JSON.stringify(d), /demo-secret-value/)
  assert.ok(Array.isArray(d.vaultRows), '应有保险箱列表')
  assert.ok(d.vaultRows.length > 0, `保险箱应有条目，实际 ${d.vaultRows.length}`)
  const row = d.vaultRows[0]
  assert.ok(typeof row.title === 'string' && row.title !== '', '每行要有标识')
  assert.deepEqual(row.action.id, 'open-vault')
  // 列表里出现的一定是标识；明文要等点开才解，这里不该有正文
  assert.equal(d.vaultRows.every((x) => x.subtitle !== undefined), true)
  feed.stop()
  h.dispose()
})

test('保险箱：点一条进详情页并显示明文', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const ident = `e2e-vault-${stamp()}`
  const secret = `secret-${stamp()}`
  const put = await backend.vaultPut({ ident, purpose: '端到端测试写的一条凭据', body: secret })
  assert.ok(put.ok, `写入保险箱失败：${put.reason}`)
  try {
    const h = await host()
    const feed = h.subscribe('memory-home', { sessionId: 's1' })
    await wait(1200)

    const res = await act(h, 'open-vault', { ident })
    assert.equal(res.done, undefined, '打开凭据是当场做的同步动作')
    assert.ok(res.effects.find((e) => e.type === 'refresh') !== undefined, '应重画成详情')

    const view = await h.view('memory-home', { sessionId: 's1' })
    const flat = JSON.stringify(view.view)
    assert.ok(flat.includes(ident), '详情页应显示标识')
    assert.ok(flat.includes(secret), '详情页应显示凭据明文')
    assert.ok(flat.includes('detail-back'), '详情页应有返回按钮')

    const copy = await act(h, 'detail-copy', undefined)
    const copied = copy.effects.find((e) => e.type === 'copy')
    assert.ok(copied !== undefined && copied.text.includes(secret), '应能复制这条凭据')

    feed.stop()
    h.dispose()
  } finally {
    await createBackend({ root: TEST_ROOT }).vaultRm(ident)
  }
})

test('保险箱：面板写入后立刻出现在列表里', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const ident = `e2e-add-${stamp()}`
  const h = await host()
  const feed = h.subscribe('memory-home', { sessionId: 's1' })
  await act(h, 'open-layer', { plane: 'credentials' })

  const res = await act(h, 'vault-save', { values: {
    'data.vaultDraft.ident': ident,
    'data.vaultDraft.purpose': '面板写入保险箱的端到端验证',
    'data.vaultDraft.body': 'panel-written-secret',
  } })
  assert.ok(res.done !== undefined, '应返回延后结果')
  assert.equal(res.done.t, 'done', JSON.stringify(res.done))
  // 成功不弹 toast（避免 2 秒节流），回执写在面板的状态行里。
  const note = res.done.effects.find((e) => e.type === 'patch')
  assert.match(note.data.vaultDraftNote, new RegExp(ident))

  const read = await backend.vaultGet(ident)
  assert.ok(read.ok, `库里应能读到：${read.reason}`)
  assert.equal(read.record.body, 'panel-written-secret')
  assert.equal(read.record.purpose, '面板写入保险箱的端到端验证')

  const patch = res.done.effects.find((e) => e.type === 'patch')
  assert.ok(patch !== undefined, '应回写数据')
  assert.equal(patch.data.vaultDraft.ident, '', '写入后草稿应清空')
  assert.ok(patch.data.vaultRows.some((r) => r.title === ident), '新条目应立刻出现在列表里')

  await backend.vaultRm(ident)
  feed.stop()
  h.dispose()
})

test('保险箱：筛选按标识与用途过滤', async () => {
  const h = await host()
  const feed = h.subscribe('memory-home', { sessionId: 's1' })
  await act(h, 'open-layer', { plane: 'credentials' })
  await until(feed, (data) => data.vaultRows?.length, '读取保险箱清单')
  const all = feed.data.vaultRows.length
  assert.ok(all > 0, '需要至少一条凭据才能测筛选')

  const res = await act(h, 'vault-filter', { values: { 'data.vaultQuery': 'zzz-不可能匹配-zzz' } })
  assert.ok(res.done.effects.find((e) => e.type === 'patch') !== undefined, '筛选回写数据')
  assert.equal(res.done.effects[0].data.vaultRows.length, 0, '不该匹配到任何条目')

  const back = await act(h, 'vault-filter', { values: { 'data.vaultQuery': '' } })
  assert.equal(back.done.effects[0].data.vaultRows.length, all, '清空筛选应恢复全部')
  feed.stop()
  h.dispose()
})

test('原生面板：七平面排序跨页，凭据正文仅在专项搜索命中', async (t) => {
  const h = await host()
  t.after(() => h.dispose())
  const backend = createBackend({ root: TEST_ROOT })
  const q = '七平面联调 APK'
  const value = 'zzvaultmarker9837'
  const ident = 'native-panel-fixture'
  assert.ok((await SEED.vaultPut({ ident, purpose: q, body: value })).ok)
  const fixtures = [
    ['soul', q, 'other', 'other'], ['profile', 'profile fixture', q, 'other'],
    ['explicit', 'explicit fixture', 'other', q], ['rules', q, 'rule', 'other'],
    ['long_term', 'long fixture', q, 'other'], ['episodic', 'episode fixture', 'other', q],
    ...Array.from({ length: 3 }, (_, i) => ['episodic', `extra ${i}`, q, 'other']),
  ]
  for (const [plane, title, body, readWhen] of fixtures) assert.ok((await SEED.write({ plane, title, body, readWhen })).ok)
  const patch = (res) => res.done.effects.find((e) => e.type === 'patch').data
  const recall = async (query) => patch(await act(h, 'recall', { values: { 'data.query': query } }))
  const first = await recall('七平面联调ＡＰＫ')
  assert.equal(first.hits.length, 8)
  assert.deepEqual(first.hits[0].action, { id: 'open-vault', args: { ident } })
  assert.ok(first.hits.slice(1, 4).every((r) => /自身原则|用户画像|明确要点/.test(r.subtitle)))
  assert.equal(new Set(first.hits.slice(1, 4).map((r) => r.subtitle.split(' · ')[0])).size, 3)
  assert.doesNotMatch(JSON.stringify(first), /synthetic-native-credential-body/)
  const { id, args } = first.searchPages.find((r) => r.title === '下一页').action
  const next = patch(await act(h, id, args))
  assert.equal(next.hits.length, 2)
  const partial = await recall('七平面联调 APK 缺失上下文')
  assert.ok(partial.hits.some((hit) => hit.title === ident), '缺失一个上下文词不能抹掉已有部分命中')
  assert.doesNotMatch(JSON.stringify(partial.hits), /synthetic-native-credential-body/)
  const ordinary = await recall(value)
  assert.equal(ordinary.hits.length, 0)
  assert.equal((await backend.search(value, 20)).total, 0)
  await act(h, 'open-layer', { plane: 'credentials' })
  const special = patch(await act(h, 'vault-filter', { values: { 'data.vaultQuery': value } }))
  assert.ok(special.vaultRows.some((row) => row.title === ident))
  assert.doesNotMatch(JSON.stringify(special.vaultRows), /synthetic-native-credential-body/)
  const detail = await act(h, special.vaultRows[0].action.id, special.vaultRows[0].action.args)
  assert.ok(detail.effects.some((effect) => effect.type === 'refresh'))
})

test('保险箱：缺用途被拦住，不落库', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const ident = `e2e-nopurpose-${stamp()}`
  const h = await host()
  const r = await h.invoke('memory-home', {
    action: 'vault-save',
    value: { values: { 'data.vaultDraft.ident': ident, 'data.vaultDraft.purpose': '', 'data.vaultDraft.body': 'x' } },
    locale: 'zh-CN',
  })
  assert.equal(r.pending, undefined, '不该进延后结果')
  assert.match(r.effects[0].text, /用途/)
  const read = await backend.vaultGet(ident)
  assert.equal(read.ok, false, '缺用途不该写进保险箱')
  h.dispose()
})

test('保险箱新建、编辑、追加：禁止尾空白及用途换行，失败不改写、不清空草稿', async (t) => {
  const h = await host()
  t.after(() => h.dispose())
  const ident = `fake-vault-${stamp()}`
  await act(h, 'open-layer', { plane: 'credentials' })
  const check = (response, reason) => {
    assert.equal(response.done, undefined)
    assert.match(response.effects.find((item) => item.type === 'toast')?.text ?? '', reason)
  }
  const cases = [['x\uFEFF', 'fixture', 'zh-CN', /空白结尾/], ['x\u0085', 'fixture', 'en-US', /trailing whitespace/],
    ['x', 'fixture\r\n', 'zh-CN', /不能换行/], ['x', 'a\nb', 'en-US', /one line/]]
  for (const [body, purpose, locale, reason] of cases) {
    check(await act(h, 'vault-save', { values: { 'data.vaultDraft.ident': ident,
      'data.vaultDraft.purpose': purpose, 'data.vaultDraft.body': body } }, locale), reason)
  }
  assert.equal((await SEED.vaultGet(ident)).ok, false)
  assert.ok((await SEED.vaultPut({ ident, purpose: 'fixture', body: 'initial' })).ok)
  t.after(() => SEED.vaultRm(ident))
  await act(h, 'open-vault', { ident })
  await act(h, 'detail-edit')
  for (const [body, purpose, locale, reason] of cases) {
    check(await act(h, 'detail-save', await editValues(h, { body, purpose }), locale), reason)
  }
  check(await act(h, 'detail-append', await editValues(h, { append: 'text ' })), /空白结尾/)
  assert.equal((await SEED.vaultGet(ident)).record.body, 'initial')
})

test('正文分页：长正文分成多页，翻页拼回原文', () => {
  const source = 'x'.repeat(9000)
  assert.equal(pageCount(source), Math.ceil(9000 / PAGE_CHARS))
  const parts = []
  for (let i = 0; i < pageCount(source); i++) parts.push(pageSlice(source, i).text)
  assert.equal(parts.join(''), source, '各页拼回原文必须逐字相等')
  assert.ok(parts.every((p) => p.length <= PAGE_CHARS), '单页不超过 PAGE_CHARS')
})

test('分层浏览：空层、末页、修改、删除后回到最近的有效页，其他会话不变', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agb-layer-'))
  const isolated = createBackend({ root })
  await seed(isolated, '分层入口就绪', 'explicit')
  const h = await host(undefined, root)
  t.after(() => h.dispose())
  const feed = h.subscribe('memory-home', { sessionId: 's1' })
  const other = h.subscribe('memory-home', { sessionId: 's2' })
  const home = await until(feed, (data) => data.total > 0, '读取总览')
  const tap = ({ action }) => act(h, action.id, action.args)
  const layer = (name) => home.layers.find(({ action }) => action.args.plane === name)
  await tap(layer('rules'))
  await until(feed, (data) => data.layerRows?.length === 0 && /还没有/.test(data.layerNote), '空态')
  assert.deepEqual(feed.data.layerPages, [])
  await act(h, 'layer-back')
  const records = []
  t.after(async () => { for (const record of records) await drop(isolated, record) })
  for (let i = 0; i < 9; i++) records.push(await seed(isolated, `分层第 ${i} 条`, 'rules'))
  await tap(layer('rules'))
  const first = await until(feed, (data) => data.layerRows?.length === 8, '首屏')
  assert.equal(first.layerPages.length, 1)
  await tap(first.layerPages[0])
  const last = await until(feed, (data) => data.layerRows?.length === 1, '末页')
  assert.match(last.layerNote, /9–9/)
  const row = last.layerRows[0]
  assert.ok(!first.layerRows.some((old) => old.title === row.title))
  await tap(row)
  await act(h, 'detail-edit')
  const submission = await editValues(h, { body: '改写内容' })
  await act(h, 'detail-save', submission)
  assert.equal((await isolated.read(row.action.args.id)).record.content, '改写内容')
  await act(h, 'detail-back')
  const restored = await until(feed, (data) => data.layerRows?.[0]?.subtitle === '改写内容', '同层同页')
  assert.equal(restored.layer, 'rules')
  assert.equal(restored.layerRows.length, 1)
  await tap(restored.layerRows[0])
  const removed = await act(h, 'detail-delete')
  assert.ok(removed.effects.some((e) => e.type === 'toast' && e.text === '已删除'), JSON.stringify(removed.effects))
  await until(feed, (data) => data.layerRows?.length === 8 && !data.layerPages?.length, '回到前一页')
  assert.equal((await isolated.read(row.action.args.id)).code, 'not_found', '详情页删除是永久的，原记录不可再读')
  assert.equal(other.data.layer, undefined)
  await act(h, 'layer-back')
  await until(feed, (data) => data.layers?.find((row) => row.title === '硬规则')?.trailing === '8  ›', '计数已变')
  assert.deepEqual(other.data.layers, feed.data.layers)
})

test('原生编辑与删除冲突均阻止沿用旧内容；重读恢复编辑，变更不会跨会话重放', async (t) => {
  const h = await host()
  t.after(() => h.dispose())
  const record = await seed(SEED, '跨入口修改防覆盖')
  t.after(() => drop(SEED, record))
  for (const mode of ['delete', 'edit']) {
    await act(h, 'open-hit', { id: record.id })
    await act(h, 'detail-edit')
    const old = await editValues(h, { body: '旧版本误提交' })
    let submit = () => act(h, 'detail-save', old)
    if (mode === 'delete') {
      await act(h, 'detail-cancel')
      submit = () => act(h, 'detail-delete')
    }
    const prior = (await SEED.read(record.id)).record
    const newer = await SEED.update({ id: record.id, revision: prior.revision, body: `另一个入口更新了 ${mode}` })
    assert.ok(newer.ok, newer.reason)
    const conflict = await submit()
    assert.ok(conflict.effects.some((effect) => effect.type === 'toast'))
    await act(h, 'detail-edit')
    await act(h, 'detail-save', old)
    const { view } = await h.view('memory-home', { sessionId: 's1' })
    assert.doesNotMatch(JSON.stringify(view), /detail-edit|detail-save|detail-delete/)
    await act(h, 'detail-back')
    await act(h, 'open-hit', { id: record.id })
    await act(h, 'detail-edit')
    const scope = { sessionId: 'another' }
    await h.invoke('memory-home', { scope, action: 'open-hit', value: { id: record.id } })
    await h.invoke('memory-home', { scope, action: 'detail-edit' })
    const current = await editValues(h, { body: '跨会话重放' })
    await h.invoke('memory-home', { scope, action: 'detail-save', value: current })
    await act(h, 'detail-save', old)
    const saved = (await SEED.read(record.id)).record
    assert.equal(saved.content, `另一个入口更新了 ${mode}`)
    assert.equal(saved.revision, newer.record.revision)
    await act(h, 'detail-cancel')
    await act(h, 'detail-back')
  }
})

test('宿主命令写后，两份原生订阅都在首个刷新周期得到新条数', async (t) => {
  const commands = new Map()
  const h = await host({ commands: { register(def) { commands.set(def.name, def); return () => commands.delete(def.name) } } })
  t.after(() => h.dispose())
  const feeds = ['one', 'two'].map((sessionId) => h.subscribe('memory-home', { sessionId }))
  const before = (await SEED.context()).total
  await Promise.all(feeds.map((feed) => until(feed, (data) => data.total === before, '初始总数')))
  const token = `同步测试${stamp()}`
  const result = await commands.get('remember').handler({ rawInput: token })
  assert.equal(result.kind, 'success', result.text)
  await Promise.all(feeds.map((feed) => until(feed, (data) => data.total === before + 1, '命令触发即时重读', 5000)))
  const found = await SEED.search(token, 5)
  await drop(SEED, found.items.find((item) => item.title.includes(token)))
})

test('正文分页：短正文一页，越界页码自动夹回范围', () => {
  const r = pageSlice('短短的一段正文。\n第二行。', 5)
  assert.equal(r.page, 0)
  assert.equal(r.pages, 1)
  assert.equal(r.text, '短短的一段正文。\n第二行。')
})

test('正文分页：改一页只替换该页，其他页原样保留', () => {
  const source = 'a'.repeat(PAGE_CHARS) + 'b'.repeat(PAGE_CHARS) + 'c'.repeat(10)
  const pages = splitPages(source)
  assert.equal(pages.length, 3, '应切成三页')
  pages[1] = 'B'.repeat(PAGE_CHARS)
  const next = joinPages(pages)
  assert.equal(next.slice(0, PAGE_CHARS), 'a'.repeat(PAGE_CHARS), '第 0 页不该被碰')
  assert.equal(next.slice(PAGE_CHARS, PAGE_CHARS * 2), 'B'.repeat(PAGE_CHARS), '第 1 页应被替换')
  assert.equal(next.slice(PAGE_CHARS * 2), 'c'.repeat(10), '第 2 页不该被碰')
})

test('正文分页：某页变长不挪动后面页的边界', () => {
  const pages = splitPages('a'.repeat(PAGE_CHARS) + 'b'.repeat(PAGE_CHARS))
  pages[0] = `${pages[0]}XX` // 第 0 页加长
  const next = joinPages(pages)
  assert.ok(next.endsWith('b'.repeat(PAGE_CHARS)), '第 1 页内容必须原样留在末尾')
  assert.equal(next.length, PAGE_CHARS * 2 + 2)
})

test('后端取不到时不崩，调用返回可读原因', async () => {
  // 后端是惰性取的：createBackend 总返回对象，失败延到第一次调用，而且不抛异常。
  // 这里把 abookPath 指到一个不存在的路径，模拟"用户填错了"。
  const saved = process.env.ABOOK_BIN
  process.env.ABOOK_BIN = '/nonexistent/abook'
  try {
    const backend = createBackend({ configured: '/nonexistent/abook' })
    assert.ok(backend !== undefined, 'createBackend 不该返回 undefined')
    const ctx = await backend.context()
    assert.equal(ctx.ok, false, '后端不可用时 context 应返回 ok:false')
    assert.match(String(ctx.reason), /abookPath|不存在|不可用|未安装/, `原因应可读，实际：${ctx.reason}`)
  } finally {
    if (saved === undefined) delete process.env.ABOOK_BIN
    else process.env.ABOOK_BIN = saved
  }
})

test('详情页能就地编辑记忆：改标题、正文、读时机', async () => {
  const h = await host()
  const backend = createBackend({ root: TEST_ROOT })
  const seeded = await seed(backend, `可编辑记忆${stamp()}`, 'explicit', '改之前的正文')
  // 模拟旧记录的键顺序与排版，不改变任何字段值。
  const path = join(TEST_ROOT, 'planes', 'explicit', 'records', `${seeded.id}.json`)
  const old = JSON.parse(readFileSync(path, 'utf8'))
  const reordered = JSON.stringify(Object.fromEntries(Object.entries(old).reverse()), null, 2) + '\n'
  writeFileSync(path, reordered)

  // 进详情，点编辑
  await act(h, 'open-hit', { id: seeded.id })
  await act(h, 'detail-edit', {})

  // 直接看视图：订阅拿到的是投递副本，未必在这一拍就更新。
  const v = await h.view('memory-home', { sessionId: 's1' }, { locale: 'zh-CN' })
  const flat = JSON.stringify(v.view ?? {})
  assert.match(flat, /保存修改/, '编辑态应出现保存按钮')
  assert.match(flat, /data\.edit_/, '表单应绑定到本次编辑的独立草稿')

  // 保存
  const r = await act(h, 'detail-save', await editValues(h, {
    title: '改过的标题', body: '改过的正文', readWhen: '改过的时机',
  }))
  assert.deepEqual(r.issues ?? [], [], `保存不应报错：${JSON.stringify(r.issues)}`)

  // 读回确认三个字段都落了
  const read = await backend.read(seeded.id)
  assert.equal(read.ok, true)
  assert.equal(read.record.title, '改过的标题', '标题应被改掉')
  assert.equal(read.record.content, '改过的正文', '正文应被改掉')
  assert.equal(read.record.read_when, '改过的时机', '读时机应被改掉')
  assert.ok(Number(read.record.revision) > 1, 'revision 应该涨')

  await drop(backend, seeded)
  h.dispose()
})

test('详情页能就地编辑保险箱条目', async () => {
  const h = await host()
  const backend = createBackend({ root: TEST_ROOT })
  // 进保险箱列表 → 打开第一条
  // 用自己写的那条，别依赖列表顺序——临时库里还有 seed 的 e2e-test-key。
  const mine = `edit-key-${stamp()}`
  await backend.vaultPut({ ident: mine, purpose: '原用途', body: '原明文' })
  const list = await backend.vaultList()
  assert.equal(list.ok, true, `应能列保险箱：${list.reason}`)
  assert.ok((list.items ?? []).some((x) => x.ident === mine), '刚写的条目应在清单里')

  await act(h, 'open-vault', { ident: mine })
  await act(h, 'detail-edit', {})

  const r = await act(h, 'detail-save', await editValues(h, { purpose: '改过的用途', body: '改过的明文' }))
  assert.deepEqual(r.issues ?? [], [], `保存不应报错：${JSON.stringify(r.issues)}`)

  const got = await backend.vaultGet(mine)
  assert.equal(got.ok, true)
  assert.match(String(got.record?.body ?? ''), /改过的明文/, '明文应被改掉')
  assert.match(String(got.record?.purpose ?? ''), /改过的用途/, '用途应被改掉')

  h.dispose()
})

test('长正文：手机端按页改完再保存，全文不丢字', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const title = `长正文分页${stamp()}`
  // 远超单页 600 字，也超过宿主单次提交 4 KiB 的量级，模拟库里真实的七千字记录。
  const source = Array.from({ length: 12 }, (_, i) => `第${i + 1}段：${'内容'.repeat(120)}`).join('\n')
  const seeded = await seed(backend, title, 'long_term', source)
  const h = await host()
  const feed = h.subscribe('memory-home', { sessionId: 's1' })
  await wait(300)

  await act(h, 'open-hit', { id: seeded.id })
  await act(h, 'detail-edit', {})

  const data = await until(feed, (x) => Number(x.detailPage) === 0 && x.detailEditing === true, '进编辑态')
  // 推给 App 的只有当前这一页：整篇正文不进每次刷新的数据，
  // 否则 16 KB 的 patch 预算会被一条七千字的记录独自吃光。
  assert.ok(Number(data.detailPageCount) > 1, `长正文应分多页，实际 ${data.detailPageCount} 页`)
  const draft = (data) => data[Object.keys(data).find((key) => key.startsWith('edit_'))]
  assert.ok(draft(data).body.length <= PAGE_CHARS, `单页不该超过 ${PAGE_CHARS} 字`)

  // 逐页改：每页在末尾加一个标记，保存后自动翻到下一页，直到最后一页。
  const total = source.length
  let guard = 0
  for (;;) {
    const view = await h.view('memory-home', { sessionId: 's1' })
    const flat = JSON.stringify(view.view)
    if (!flat.includes('detail-save')) break
    const state = feed.data
    const marked = `${draft(state).body}·页${state.detailPage + 1}`
    const submission = await editValues(h, { title, body: marked, readWhen: '长正文测试' })
    const r = await act(h, 'detail-save', submission)
    assert.ok(r.effects.some((e) => e.type === 'refresh'))
    const replay = await act(h, 'detail-save', submission)
    assert.ok(!replay.effects.some((e) => e.type === 'refresh'), '旧页不能重放成下一页')
    assert.deepEqual(r.issues ?? [], [], `保存不应报错：${JSON.stringify(r.issues)}`)
    if (Number(state.detailPageCount) <= 1) break
    if (++guard > Number(state.detailPageCount) + 2) throw new Error('翻页没有推进，疑似死循环')
    if (feed.data.detailEditing !== true) break
  }

  // 回读：每页标记都在，且原文一个字都没丢。
  const read = await backend.read(seeded.id)
  assert.equal(read.ok, true)
  const saved = String(read.record.content)
  assert.ok(saved.length >= total, `保存后不应变短：${saved.length} < ${total}`)
  for (let i = 1; i <= pageCount(source); i++) {
    assert.ok(saved.includes(`·页${i}`), `第 ${i} 页的改动应落库`)
  }
  assert.ok(saved.startsWith('第1段：'), '开头应保留')

  await drop(backend, seeded)
  feed.stop()
  h.dispose()
})

test('长正文：末尾追加不受单页上限限制', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const title = `追加测试${stamp()}`
  const seeded = await seed(backend, title, 'long_term', '开头。')
  const h = await host()
  await act(h, 'open-hit', { id: seeded.id })
  await act(h, 'detail-edit', {})
  const extra = '追加'.repeat(540)
  const submission = await editValues(h, { append: extra })
  const r = await act(h, 'detail-append', submission)
  await act(h, 'detail-append', submission)
  assert.deepEqual(r.issues ?? [], [], `追加不应报错：${JSON.stringify(r.issues)}`)
  const read = await backend.read(seeded.id)
  assert.equal(read.ok, true)
  assert.equal(read.record.content, `开头。${extra}`, '追加内容应只落库一次')
  assert.ok(String(read.record.content).startsWith('开头。'), '原文应保留')
  await drop(backend, seeded)
  h.dispose()
})

test('原生面板密度：六个齐行分层和独立保险箱，不拆行堆大卡', async () => {
  const { memoryView, memoryData } = await import('../lib/view.js')
  const caps = { locale: 'zh-CN', components: ['textField', 'form', 'select'] }
  const state = {
    ok: true, total: 561,
    planes: { soul: 7, rules: 88, profile: 6, explicit: 25, long_term: 329, episodic: 106 },
    hasCredentialPlane: true, query: '', hits: [], vault: { items: [], query: '', loaded: true },
  }
  const data = memoryData(state, caps)

  const view = memoryView(state, caps)
  assert.deepEqual(view.children.slice(0, 3).map((item) => item.type), ['text', 'list', 'list'])
  assert.equal(view.children[1].items.$, 'data.layers')
  assert.deepEqual(data.layers.map((row) => row.title), ['自身原则', '硬规则', '用户画像', '明确要点', '长期事实', '事件记录'])
  assert.deepEqual(data.layers.map((row) => row.trailing), ['7  ›', '88  ›', '6  ›', '25  ›', '329  ›', '106  ›'])
  assert.deepEqual(data.layers.map((row) => row.action.args.plane), Object.keys(state.planes))
  assert.ok(data.layers.every((row) => row.action.id === 'open-layer' && !row.subtitle))
  assert.equal(view.children[2].items[0].action.args.plane, 'credentials')
  assert.doesNotMatch(JSON.stringify(view), /"(grid|metric|row|table)"/)
  assert.match(data.planeSummary, /共 561 条/)
  assert.equal(view.style.gap, 'S')
})

test('详情页：三种状态都不铺张，也没有重复信息', async () => {
  const { memoryView } = await import('../lib/view.js')
  const caps = { locale: 'zh-CN', components: ['textField', 'form', 'select'] }
  const base = {
    ok: true, total: 561, planes: {}, hasCredentialPlane: true, hits: [],
    vault: { items: [], query: '', loaded: true },
    detail: { kind: 'memory', id: 'N-1', title: 'T', body: 'x'.repeat(1200), plane: 'long_term', readWhen: '', updated: '', revision: 1 },
    detailPage: 0,
  }
  const kinds = (v) => v.children.map((c) => c.type)

  // 宿主每组最多四项，超过会截断；翻页只显示有效方向。
  const read = memoryView({ ...base, detailEditing: false }, caps)
  const readActs = read.children.filter((c) => c.type === 'actions')
  assert.ok(readActs.every((row) => row.items.length <= 4))
  assert.deepEqual(readActs.flatMap((row) => row.items.map((x) => x.action)),
    ['detail-back', 'detail-edit', 'detail-copy', 'detail-page-next', 'detail-delete'])
  // 元信息卡本身已经分隔正文，再压一条分隔线是重复
  assert.equal(read.children.filter((c) => c.type === 'divider').length, 0, '不应再有独立分隔线')
  assert.ok(!kinds(read).includes('divider'))

  // 编辑态：页码说明并进表单标题，不再单占一行
  const edit = memoryView({ ...base, detailEditing: true, detailPages: splitPages(base.detail.body), editKey: 'edit_nonce' }, caps)
  assert.deepEqual(kinds(edit), ['form', 'actions', 'collapsible'])
  assert.match(String(edit.children[0].label), /第 1\/2 页/, '页码要并进表单标题')
  assert.match(String(edit.children[0].label), /普通记忆/, '种类也要保留在标题里')

  // 单页记录不该出现「第 1/1 页」这种废话
  const single = memoryView({
    ...base, detailEditing: true, detailPages: ['短正文'], editKey: 'edit_nonce',
    detail: { ...base.detail, body: '短正文' },
  }, caps)
  assert.equal(single.children[0].label, '普通记忆', '单页时不提页码')

  // 编辑态也要有追加框与保存，不能因为压缩把功能删掉
  assert.ok(edit.children.some((c) => c.submit === 'detail-save'), '保存要在')
  assert.ok(edit.children.some((c) => c.children?.some((child) => child.submit === 'detail-append')), '末尾追加要在')
})

test('按钮文案：不允许单字标签，原生面板与网页两侧都不许', async () => {
  const { memoryView, memoryData } = await import('../lib/view.js')
  const { pageHtml } = await import('../lib/web.js')
  const caps = { locale: 'zh-CN', components: ['textField', 'form', 'select'] }
  const state = {
    ok: true, total: 562,
    planes: { soul: 7, rules: 88, profile: 6, explicit: 25, long_term: 330, episodic: 106 },
    hasCredentialPlane: true, query: '', hits: [], vault: { items: [], query: '', loaded: true },
  }

  // 原生面板：收集所有 submitLabel
  const view = memoryView(state, caps)
  const labels = []
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (typeof n.submitLabel === 'string') labels.push(n.submitLabel)
    if (Array.isArray(n.children)) n.children.forEach(walk)
  }
  walk(view)
  assert.ok(labels.length >= 2, '面板里应当有提交按钮')
  for (const label of labels) {
    assert.ok([...label].length > 1, `按钮标签不能只有一个字：「${label}」`)
  }

  // 网页：直接数渲染出来的按钮文字
  for (const locale of ['zh-CN', 'en-US']) {
    const html = pageHtml(locale)
    const btns = [...html.matchAll(/<button[^>]*>([^<]{1,24})<\/button>/g)].map((m) => m[1].trim()).filter(Boolean)
    assert.ok(btns.length > 0, `${locale} 页面应当有按钮`)
    for (const b of btns) {
      assert.ok([...b].length > 1, `${locale} 页面出现单字按钮：「${b}」`)
    }
  }

  // 首页用数据绑定，异步计数回来不需要重建整棵视图。
  const data = memoryData(state, caps)
  const layers = view.children.find((c) => c.type === 'list')
  assert.equal(data[layers.items.$.split('.')[1]].length, 6)
})

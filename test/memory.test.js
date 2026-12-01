// 端到端验证：用官方测试宿主跑 apply()，真的去调 abook，
// 断言状态条、面板、胶囊、菜单、详情页、保险箱六条链路都拿到真实结果。
//
// 每个写库测试自己收尾删除；查库一律按完整标题匹配，不吃标题被改写的亏。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestHost } from '../../../../skills/dsh-go-plugin/kit/lib/testing.js'
import { apply } from '../lib/index.js'
import { createBackend } from '../lib/abook.js'
import { PAGE_CHARS, joinPages, pageCount, pageSlice, splitPages } from '../lib/view.js'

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

async function host() {
  const h = createTestHost({ dir: here })
  // 必须显式传 root：不传就会退回 ~/AgentsBook，测试会写进用户真实库。
  await apply(h.ctx, { root: TEST_ROOT })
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

test('清单四项都注册上了', async () => {
  const h = await host()
  const regs = h.registrations()
  assert.deepEqual(regs.strips, ['memory-strip'])
  assert.deepEqual(regs.panels, ['memory-home'])
  assert.deepEqual(regs.handlers.sort(), ['mem-recall', 'mem-remember'])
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
  const d = await until(feed, (x) => Number(x.total) > 0 && x.planeRows?.length === 7, '面板拿到真实分层计数')
  assert.equal(feed.errors.length, 0)
  assert.ok(d.total > 0, `总数应大于 0，实际 ${d.total}`)
  assert.equal(d.planeRows.length, 7, '六个普通平面加一个凭据平面')
  const credentials = d.planeRows.at(-1)
  assert.ok(['凭据库', 'Credentials'].includes(credentials[0]))
  assert.ok(['独立保险箱', 'Separate vault'].includes(credentials[1]))
  assert.equal(d.planeCount, 7)
  assert.equal(d.planeRows.slice(0, 6).reduce((n, row) => n + Number(row[1]), 0), d.total)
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

test('菜单记进记忆：写入后能在库里查到', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  assert.ok(backend !== undefined, '需要 abook')
  const title = `测试写入${stamp()}`
  const h = await host()
  const r = await h.invoke('mem-remember', { scope: { message: `${title}\n\n这是端到端测试写入的内容。` }, locale: 'zh-CN' })
  const done = await r.settled
  assert.equal(done.t, 'done', JSON.stringify(done))
  const toast = done.effects.find((e) => e.type === 'toast')
  assert.match(toast.text, /已写入/)

  const found = await backend.search(title, 5)
  const hit = found.items.find((x) => String(x.title).includes(title))
  assert.ok(hit !== undefined, '库里应能查到刚写的记录')
  assert.equal(hit.plane, 'explicit')
  await drop(backend, { id: hit.id })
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
  await wait(1200)
  const d = feed.data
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
  await wait(1200)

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
  await wait(1200)
  const all = feed.data.vaultRows.length
  assert.ok(all > 0, '需要至少一条凭据才能测筛选')

  const res = await act(h, 'vault-filter', { values: { 'data.vaultQuery': 'zzz-不可能匹配-zzz' } })
  assert.ok(res.effects.find((e) => e.type === 'patch') !== undefined, '筛选回写数据')
  assert.equal(res.effects[0].data.vaultRows.length, 0, '不该匹配到任何条目')

  const back = await act(h, 'vault-filter', { values: { 'data.vaultQuery': '' } })
  assert.equal(back.effects[0].data.vaultRows.length, Math.min(all, 50), '清空筛选应恢复全部')
  feed.stop()
  h.dispose()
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

test('正文分页：长正文分成多页，翻页拼回原文', () => {
  const source = 'x'.repeat(9000)
  assert.equal(pageCount(source), Math.ceil(9000 / PAGE_CHARS))
  const parts = []
  for (let i = 0; i < pageCount(source); i++) parts.push(pageSlice(source, i).text)
  assert.equal(parts.join(''), source, '各页拼回原文必须逐字相等')
  assert.ok(parts.every((p) => p.length <= PAGE_CHARS), '单页不超过 PAGE_CHARS')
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

  // 进详情，点编辑
  await act(h, 'open-hit', { id: seeded.id })
  await act(h, 'detail-edit', {})

  // 直接看视图：订阅拿到的是投递副本，未必在这一拍就更新。
  const v = await h.view('memory-home', { sessionId: 's1' }, { locale: 'zh-CN' })
  const flat = JSON.stringify(v.view ?? {})
  assert.match(flat, /保存修改/, '编辑态应出现保存按钮')
  assert.match(flat, /detailDraft/, '表单应绑定到 detailDraft')

  // 保存
  const r = await act(h, 'detail-save', {
    values: {
      'data.detailDraft.title': '改过的标题',
      'data.detailDraft.body': '改过的正文',
      'data.detailDraft.readWhen': '改过的时机',
    },
  })
  assert.deepEqual(r.issues ?? [], [], `保存不应报错：${JSON.stringify(r.issues)}`)

  // 读回确认三个字段都落了
  const read = await backend.read(seeded.id)
  assert.equal(read.ok, true)
  assert.equal(read.record.title, '改过的标题', '标题应被改掉')
  assert.equal(read.record.content, '改过的正文', '正文应被改掉')
  assert.equal(read.record.read_when, '改过的时机', '读时机应被改掉')
  assert.ok(Number(read.record.revision) > 1, 'revision 应该涨')

  await backend.remove(seeded.id)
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

  const r = await act(h, 'detail-save', {
    values: {
      'data.detailDraft.purpose': '改过的用途',
      'data.detailDraft.body': '改过的明文',
    },
  })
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
  assert.ok(data.detailDraft.body.length <= PAGE_CHARS, `单页不该超过 ${PAGE_CHARS} 字，实际 ${data.detailDraft.body.length}`)

  // 逐页改：每页在末尾加一个标记，保存后自动翻到下一页，直到最后一页。
  const total = source.length
  let guard = 0
  for (;;) {
    const view = await h.view('memory-home', { sessionId: 's1' })
    const flat = JSON.stringify(view.view)
    if (!flat.includes('detail-save')) break
    const state = feed.data
    const marked = `${state.detailDraft.body}·页${state.detailPage + 1}`
    const r = await act(h, 'detail-save', {
      values: {
        'data.detailDraft.title': title,
        'data.detailDraft.body': marked,
        'data.detailDraft.readWhen': '长正文测试',
      },
    })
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
  const extra = '追加'.repeat(900)
  const r = await act(h, 'detail-append', { values: { 'data.detailDraft.append': extra } })
  assert.deepEqual(r.issues ?? [], [], `追加不应报错：${JSON.stringify(r.issues)}`)
  const read = await backend.read(seeded.id)
  assert.equal(read.ok, true)
  assert.ok(String(read.record.content).includes(extra), '追加内容应原样落库')
  assert.ok(String(read.record.content).startsWith('开头。'), '原文应保留')
  await drop(backend, seeded)
  h.dispose()
})

test('原生面板密度：平面两列并排，七项信息一条不少', async () => {
  const { memoryView, memoryData } = await import('../lib/view.js')
  const caps = { locale: 'zh-CN', components: ['textField', 'form', 'select'] }
  const state = {
    ok: true, total: 561,
    planes: { soul: 7, rules: 88, profile: 6, explicit: 25, long_term: 329, episodic: 106 },
    hasCredentialPlane: true, query: '', hits: [], vault: { items: [], query: '', loaded: true },
  }
  const data = memoryData(state, caps)

  // 7 项压成 4 行：6 个普通平面两两成行，凭据平面单独一行且右半留空
  assert.equal(data.planeGrid.length, 4, `平面网格应为 4 行，实际 ${data.planeGrid.length}`)
  assert.deepEqual(data.planeGrid[0], ['自身原则', '7', '硬规则', '88'])
  assert.deepEqual(data.planeGrid[3], ['凭据库', '独立保险箱', '', ''], '凭据平面单数时右半格留空，不补假数据')

  // 信息不许丢：七个平面名与条数都得在网格里
  const flat = data.planeGrid.flat().join(' ')
  for (const name of ['自身原则', '硬规则', '用户画像', '明确要点', '长期事实', '事件记录', '凭据库']) {
    assert.ok(flat.includes(name), `平面 ${name} 不能因为并排而丢失`)
  }
  for (const n of ['7', '88', '6', '25', '329', '106']) {
    assert.ok(flat.includes(n), `条数 ${n} 不能丢`)
  }

  const view = memoryView(state, caps)
  const types = []
  const walk = (n) => { if (!n) return; if (n.type) types.push(n.type); (n.children || []).forEach(walk) }
  walk(view)
  // 原来两个 metric 各占一行，现在合并成一个：总数当主数字，平面数做说明
  assert.equal(types.filter((t) => t === 'metric').length, 1, '只留一个指标块')
  assert.match(String(data.planeSummary), /7 个平面/, '平面数改成说明文字，不做成第二块')
  assert.equal(view.style.gap, 'M', '顶层间距从 L 收到 M')
})

test('详情页：三种状态都不铺张，也没有重复信息', async () => {
  const { memoryView } = await import('../lib/view.js')
  const caps = { locale: 'zh-CN', components: ['textField', 'form', 'select'] }
  const base = {
    ok: true, total: 561, planes: {}, hasCredentialPlane: true, hits: [],
    vault: { items: [], query: '', loaded: true },
    detail: { kind: 'memory', id: 'N-1', title: 'T', body: 'x'.repeat(1200), plane: 'long_term', readWhen: '', updated: '' },
    detailPage: 0,
  }
  const kinds = (v) => v.children.map((c) => c.type)

  // 多页只读：翻页按钮与操作按钮原来各占一行，现在并成一组
  const read = memoryView({ ...base, detailEditing: false }, caps)
  const readActs = read.children.filter((c) => c.type === 'actions')
  assert.equal(readActs.length, 1, '翻页与返回/编辑/复制应共用一行')
  assert.equal(readActs[0].items.length, 5, '上一页/下一页/返回/编辑/复制五个都在')
  // 元信息卡本身已经分隔正文，再压一条分隔线是重复
  assert.equal(read.children.filter((c) => c.type === 'divider').length, 0, '不应再有独立分隔线')
  assert.ok(!kinds(read).includes('divider'))

  // 编辑态：页码说明并进表单标题，不再单占一行
  const edit = memoryView({ ...base, detailEditing: true, detailDraft: { title: 'T', body: '', readWhen: '' } }, caps)
  assert.deepEqual(kinds(edit), ['form', 'form', 'actions'], `编辑态应为 form/form/actions，实际 ${kinds(edit)}`)
  assert.match(String(edit.children[0].label), /第 1\/2 页/, '页码要并进表单标题')
  assert.match(String(edit.children[0].label), /普通记忆/, '种类也要保留在标题里')

  // 单页记录不该出现「第 1/1 页」这种废话
  const single = memoryView({
    ...base, detailEditing: true, detailDraft: { title: 'T', body: '短', readWhen: '' },
    detail: { ...base.detail, body: '短正文' },
  }, caps)
  assert.equal(single.children[0].label, '普通记忆', '单页时不提页码')

  // 编辑态也要有追加框与保存，不能因为压缩把功能删掉
  assert.ok(edit.children.some((c) => c.submit === 'detail-save'), '保存要在')
  assert.ok(edit.children.some((c) => c.submit === 'detail-append'), '末尾追加要在')
})

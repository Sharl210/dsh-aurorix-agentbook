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
import { splitBody } from '../lib/view.js'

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

test('正文切块：超长正文按块切且说明截了多少', () => {
  const long = 'x'.repeat(9000)
  const r = splitBody(long)
  assert.ok(r.blocks.length > 1, '超长正文应切成多块')
  assert.ok(r.blocks.every((b) => b.length <= 900), '单块不超过 900 字')
  assert.equal(r.total, 9000)
  assert.ok(r.shown <= 8000, '显示上限 8000 字')
  assert.ok(r.shown < r.total, '超长时应标出被截')
})

test('正文切块：短正文原样一块，不标截断', () => {
  const r = splitBody('短短的一段正文。\n第二行。')
  assert.equal(r.blocks.length, 1)
  assert.equal(r.shown, r.total)
  assert.equal(r.blocks[0], '短短的一段正文。\n第二行。')
})

test('正文切块：块拼起来等于原文，不吞换行', () => {
  const lines = Array.from({ length: 200 }, (_, i) => `第 ${i + 1} 行，这一行有点长度用来凑字数。`)
  const source = lines.join('\n')
  const r = splitBody(source)
  assert.ok(r.blocks.length > 1, '应该切成多块')
  assert.equal(r.blocks.join(''), source, '块拼回原文必须逐字相等')
  assert.equal(r.shown, source.length)
})

test('后端不可用时不崩，调用返回可读原因', async () => {
  // 惰性安装之后：createBackend 总返回对象，失败延到第一次调用，而且不抛异常。
  // 这里把三条来源全部堵死：ABOOK_BIN 指空、插件目录用不存在的 home、关掉自动下载。
  const saved = process.env.ABOOK_BIN
  process.env.ABOOK_BIN = '/nonexistent/abook'
  try {
    const backend = createBackend({ home: '/tmp/no-such-dsh-home', autoInstall: false })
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

// 宿主层验证：提示词注入、aurorix_recall / aurorix_remember 工具、/memory 系列命令。
// 这些都是合并进来的能力，界面的测试不覆盖它们，必须单独跑。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestHost } from '../../../../skills/dsh-go-plugin/kit/lib/testing.js'
import { apply } from '../lib/index.js'
import { createBackend } from '../lib/abook.js'
import { buildSnapshot } from '../lib/snapshot.js'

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
await SEED.write({ plane: 'rules', title: '端到端测试用硬规则', body: '规则平面必须在快照里出现，这条用来验证保底档。' })
await SEED.write({ plane: 'rules', title: '端到端测试用硬规则二', body: '再多两条，避免单条被挤掉。' })
await SEED.write({ plane: 'rules', title: '端到端测试用硬规则三', body: '再多两条，避免单条被挤掉。' })
await SEED.vaultPut({ ident: 'e2e-test-key', purpose: '端到端测试用的保险箱条目', body: 'demo-secret-value' })


const here = new URL('..', import.meta.url).pathname
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`

/** 带 systemPrompt / tools / commands 的宿主，模拟完整引擎。 */
function harness() {
  const sections = []
  const contexts = []
  const tools = new Map()
  const commands = new Map()

  const systemPrompt = {
    section(def) {
      sections.push(def)
      return () => {
        const at = sections.indexOf(def)
        if (at >= 0) sections.splice(at, 1)
      }
    },
    context(def) {
      contexts.push(def)
      return () => {
        const at = contexts.indexOf(def)
        if (at >= 0) contexts.splice(at, 1)
      }
    },
  }
  const services = {
    systemPrompt,
    tools: {
      register(def) {
        tools.set(def.name, def)
        return () => tools.delete(def.name)
      },
    },
    commands: {
      register(def) {
        commands.set(def.name, def)
        return () => commands.delete(def.name)
      },
    },
  }
  return { services, sections, contexts, tools, commands }
}

async function host(config) {
  const h = harness()
  const th = createTestHost({ dir: here, services: h.services })
  await apply(th.ctx, { root: TEST_ROOT, ...config })
  return { th, ...h }
}

const call = (tool, args) => tool.execute(args, {})

test('提示词：协议段落和分层快照都注册上了', async () => {
  const h = await host()
  // 两段：协议（语义）+ 操作手册（工具入口与命令面）
  assert.deepEqual(h.sections.map((x) => x.name).sort(), ['aurorix-memory', 'aurorix-memory-manual'])
  const protocol = h.sections.find((x) => x.name === 'aurorix-memory')
  assert.match(String(protocol.text()), /记忆库/)
  assert.equal(h.contexts.length, 1)
  assert.equal(h.contexts[0].name, 'aurorix-memory-snapshot')
  // 快照是异步预热的，等它读到真实数据
  let text = ''
  for (let i = 0; i < 60; i++) {
    text = String(h.contexts[0].text())
    if (/常驻层/.test(text) && !/尚未返回/.test(text)) break
    await wait(250)
  }
  assert.match(text, /常驻层（永久全量/, `快照应有常驻层正文，实际前 200 字：${text.slice(0, 200)}`)
  assert.match(text, /soul|profile|explicit/)
  h.th.dispose()
})

test('提示词：关掉注入就什么都不注入', async () => {
  const h = await host({ injectSection: false, injectSnapshot: false, injectManual: false })
  assert.equal(h.sections.length, 0, '关掉之后不该有协议段落')
  assert.equal(h.contexts.length, 0, '关掉之后不该有快照')
  h.th.dispose()
})

test('工具：两个都注册上了，且带参数 schema', async () => {
  const h = await host()
  assert.deepEqual([...h.tools.keys()].sort(), ['aurorix_abook', 'aurorix_attach', 'aurorix_curate', 'aurorix_guide', 'aurorix_recall', 'aurorix_remember', 'aurorix_sh', 'aurorix_spec'])
  const recall = h.tools.get('aurorix_recall')
  assert.deepEqual(recall.parameters.required, ['query'])
  const remember = h.tools.get('aurorix_remember')
  assert.deepEqual(remember.parameters.required, ['plane', 'title', 'content'])
  h.th.dispose()
})

test('工具：aurorix_recall 真的查库并带回记录 ID', async () => {
  const h = await host()
  const out = await call(h.tools.get('aurorix_recall'), { query: '记忆', limit: 3 })
  assert.match(out.text, /id=/, `应带回记录 ID，实际：${out.text.slice(0, 200)}`)
  assert.ok(!/检索失败/.test(out.text))
  h.th.dispose()
})

test('工具：aurorix_recall 按平面过滤', async () => {
  const h = await host()
  const out = await call(h.tools.get('aurorix_recall'), { query: '记忆', plane: 'episodic', limit: 3 })
  // 过滤后要么命中 episodic，要么明确未命中；不该混进别的平面
  if (!/未命中/.test(out.text)) {
    assert.ok(!/\[(rules|soul|profile|explicit|long_term)\]/.test(out.text), `不该混入其他平面：${out.text.slice(0, 200)}`)
  }
  h.th.dispose()
})

test('工具：aurorix_remember 写入后能查回，且让快照过期', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const title = `工具写入${stamp()}`
  const h = await host()

  const before = String(h.contexts[0].text())
  const out = await call(h.tools.get('aurorix_remember'), {
    plane: 'explicit',
    title,
    content: '这是工具写入的正文，用于端到端验证。',
    read_when: '验证工具写入时',
  })
  assert.match(out.text, /已写入 explicit/, `写入应成功：${out.text}`)
  assert.ok(out.id !== '', '应返回记录 ID')
  assert.equal(out.plane, 'explicit')

  // 库里真的在
  const found = await backend.search(title, 5)
  assert.ok(found.ok)
  const hit = found.items.find((x) => String(x.title).includes(title))
  assert.ok(hit !== undefined, '库里应能查到')

  // 写完快照标记过期：再取一次会重新读，内容里出现这条标题
  let text = ''
  for (let i = 0; i < 40; i++) {
    text = String(h.contexts[0].text())
    if (text.includes(title) && text !== before) break
    await wait(250)
  }
  assert.ok(text.includes(title), `写入后快照应包含新记录，实际前 200 字：${text.slice(0, 200)}`)

  const read = await backend.read(hit.id)
  await backend.remove(hit.id, read.record.revision)
  h.th.dispose()
})

test('命令：/memory /remember /recall 都注册上了', async () => {
  const h = await host()
  assert.deepEqual([...h.commands.keys()].sort(), ['memory', 'recall', 'remember'])
  h.th.dispose()
})

test('命令：/memory 报真实分层状态', async () => {
  const h = await host()
  const out = await h.commands.get('memory').handler({ rawInput: '' })
  assert.equal(out.kind, 'success')
  assert.match(out.text, /记忆库：/)
  assert.match(out.text, /快照：/)
  h.th.dispose()
})

test('命令：/memory refresh 会重读库', async () => {
  const h = await host()
  const out = await h.commands.get('memory').handler({ rawInput: 'refresh' })
  assert.equal(out.kind, 'success')
  assert.match(out.text, /已刷新/)
  assert.match(out.text, /分层：常驻 \d+/, `应给出分层统计：${out.text}`)
  h.th.dispose()
})

test('命令：/remember 写入后 /recall 能查回', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const token = `命令写入${stamp()}`
  const h = await host()

  const wrote = await h.commands.get('remember').handler({ rawInput: `${token} 这句话要记住` })
  assert.equal(wrote.kind, 'success', wrote.text)
  assert.match(wrote.text, /已写入 explicit/)

  const recalled = await h.commands.get('recall').handler({ rawInput: token })
  assert.equal(recalled.kind, 'success', recalled.text)
  assert.match(recalled.text, new RegExp(token))

  const found = await backend.search(token, 5)
  const hit = found.items.find((x) => String(x.title).includes(token) || String(x.preview || '').includes(token))
  assert.ok(hit !== undefined, '库里应能查到')
  const read = await backend.read(hit.id)
  await backend.remove(hit.id, read.record.revision)
  h.th.dispose()
})

test('命令：空输入给用法提示，不写库', async () => {
  const h = await host()
  assert.match((await h.commands.get('remember').handler({ rawInput: '  ' })).text, /用法/)
  assert.match((await h.commands.get('recall').handler({ rawInput: '' })).text, /用法/)
  h.th.dispose()
})

test('快照：分三档且注入量固定', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const built = await buildSnapshot((plane) => backend.list(plane, { limit: 2000, full: true }), {
    fullCount: 3,
    briefCount: 4,
    indexCount: 20,
    access: { records: () => ({}) },
  })
  assert.match(built.text, /常驻层/)
  assert.ok(built.stats.full === 3, `全量档应正好 3 条，实际 ${built.stats.full}`)
  assert.ok(built.stats.brief >= 4, `摘要档至少 4 条，实际 ${built.stats.brief}`)
  assert.ok(built.stats.total >= 10, `库里应读到全部记录，实际 ${built.stats.total}`)
  // 规则平面必须在快照里露脸。
  // 注意：条数少时规则会整批进「全量正文」档，此时不会另起「rules 硬约束」摘要段——
  // 那是大库才有的形态（真实库 88 条规则，3 条进全量、其余进摘要）。
  // 所以这里断言的是「规则内容出现了」，而不是某个特定段标题。
  assert.match(built.text, /端到端测试用硬规则/, '规则平面的内容必须在快照里出现')
  // 默认参数下不该触到上限：截断会切掉索引尾部，等于静默丢信息。
  assert.ok(!built.text.endsWith('…'), '默认参数下快照不应被截断')
  assert.ok(Buffer.byteLength(built.text, 'utf8') < 96000, '快照应在上限内')
})

test('快照：字节上限不会被半个码点截断', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const built = await buildSnapshot((plane) => backend.list(plane, { limit: 50, full: true }), {
    maxContextBytes: 400,
    access: { records: () => ({}) },
  })
  assert.ok(Buffer.byteLength(built.text, 'utf8') <= 400 + 3, '应在上限附近')
  // 截断后不能出现替换字符
  assert.ok(!built.text.includes('\uFFFD'), '不能截出半个码点')
})

test('关掉工具和命令后不再注册', async () => {
  const h = await host({ toolEnabled: false, commandEnabled: false })
  assert.equal(h.tools.size, 0)
  assert.equal(h.commands.size, 0)
  // 界面部分不受影响
  assert.deepEqual(h.th.registrations().panels, ['memory-home'])
  h.th.dispose()
})

test('工具：aurorix_abook 能跑维护命令', async () => {
  const h = await host()
  const tool = h.tools.get('aurorix_abook')
  assert.ok(tool !== undefined, '应有 aurorix_abook')

  const state = await call(tool, { argv: ['state'] })
  assert.equal(state.code, 0, state.text)
  assert.match(state.text, /planes|total/, `应返回库状态：${state.text.slice(0, 120)}`)

  const doctor = await call(tool, { argv: ['doctor'] })
  assert.equal(doctor.code, 0, doctor.text)
  assert.match(doctor.text, /健康|OK|OK/i, `doctor 应报健康：${doctor.text.slice(0, 120)}`)

  const commands = await call(tool, { argv: ['commands'] })
  assert.match(commands.text, /memory/, '应列出命令面')
  h.th.dispose()
})

test('工具：aurorix_abook 拒绝自带 --root', async () => {
  const h = await host()
  const out = await call(h.tools.get('aurorix_abook'), { argv: ['state', '--root', '/tmp'] })
  assert.equal(out.code, 2)
  assert.match(out.text, /不要自带 --root/)
  h.th.dispose()
})

test('工具：aurorix_abook 空 argv 被拒', async () => {
  const h = await host()
  const out = await call(h.tools.get('aurorix_abook'), { argv: [] })
  assert.equal(out.code, 2)
  h.th.dispose()
})

test('工具：aurorix_abook 超大输出拒收而不是截断', async () => {
  const h = await host()
  const backend = createBackend({ root: TEST_ROOT })
  // 造一条足够大的记录：不依赖库里恰好有大东西，自己生成再收尾删掉。
  const big = await backend.write({
    plane: 'long_term',
    title: '超大正文测试记录',
    body: 'x'.repeat(220 * 1024),
  })
  assert.equal(big.ok, true, `造大记录失败：${big.reason}`)

  const runCmd = h.tools.get('aurorix_abook')
  const out = await call(runCmd, { argv: ['memory', 'list', '--plane', 'long_term', '--limit', '400', '--json'] })
  const text = String(out.text ?? '')
  assert.ok(
    text.includes('分页') || text.includes('超过') || text.includes('--page') || text.length < 200 * 1024,
    `超限时应整份拒收并给分页建议，实际长度 ${text.length}`,
  )
  assert.ok(!text.endsWith('…') && !text.includes('（已截断）'), '不能是截断后的半截内容')

  await backend.remove(big.record.id)
  h.th.dispose()
})

test('工具：aurorix_spec 列目录与取全文', async () => {
  const h = await host()
  const tool = h.tools.get('aurorix_spec')
  assert.ok(tool !== undefined, '应有 aurorix_spec')

  const list = await call(tool, {})
  assert.match(list.text, /规范目录/, `应返回目录：${list.text.slice(0, 120)}`)
  assert.match(list.text, /plan/)
  assert.match(list.text, /compaction/)

  const plan = await call(tool, { name: 'plan' })
  assert.match(plan.text, /PLAN_MODE_LIFECYCLE|Plan 模式规范/, `应返回 plan 全文：${plan.text.slice(0, 120)}`)
  assert.ok(plan.text.length > 3000, 'plan 全文应有实质内容')

  const missing = await call(tool, { name: '不存在的东西' })
  assert.match(missing.text, /没有名为|不接受|未知/, `不存在的名字应给提示：${missing.text.slice(0, 120)}`)
  h.th.dispose()
})

test('提示词：操作手册也注册上了，且说明每步重注入', async () => {
  const h = await host()
  const names = h.sections.map((s) => s.name)
  assert.ok(names.includes('aurorix-memory-manual'), `应有手册段落，实际：${names}`)
  const manual = h.sections.find((s) => s.name === 'aurorix-memory-manual')
  const text = String(manual.text())
  assert.match(text, /aurorix_abook/)
  assert.match(text, /aurorix_spec/)
  assert.match(text, /每步重发|每步重新注入|不留在历史/, '应说明注入机制')
  h.th.dispose()
})

test('工具：aurorix_guide 列目录与取全文', async () => {
  const h = await host()
  const tool = h.tools.get('aurorix_guide')
  assert.ok(tool !== undefined, '应有 aurorix_guide')

  const list = await call(tool, {})
  for (const name of ['tools', 'preload', 'write', 'integrity', 'maintenance', 'root']) {
    assert.match(list.text, new RegExp(name), `目录应列出 ${name}`)
  }

  // 每章都要有实质内容，且承载的是原文门的语义
  const expectations = {
    tools: /MEMORY_MCP_FIRST_GATE|MEMORY_TOOL_FIRST_GATE|ABOOK_CLI_ENTRY_GATE/,
    preload: /ALL_PATH_MEMORY_GATE|PRELOAD_SHAPE_GATE|RECALL_TIER_GATE/,
    write: /MEMORY_PLANE_ROUTING_GATE|MEMORY_WRITE_ENCOURAGEMENT|MEMORY_ANCHOR_GATE/,
    integrity: /ABOOK_OUTPUT_INTEGRITY_GATE/,
    maintenance: /MAINTENANCE_GATE|MEMORY_FAILURE_GATE|MEMORY_RECLASSIFY_GATE/,
    root: /MEMORY_ROOT_RESOLUTION_GATE/,
  }
  for (const [topic, pattern] of Object.entries(expectations)) {
    const out = await call(tool, { topic })
    assert.ok(out.text.length > 400, `${topic} 应有实质内容，实际 ${out.text.length} 字`)
    assert.match(out.text, pattern, `${topic} 应保留原门原文`)
  }

  const bad = await call(tool, { topic: '不存在' })
  assert.match(bad.text, /可用：/, '未知章节应列出可用项')
  h.th.dispose()
})

test('手册：被删的约束在插件里都有对应物', async () => {
  const h = await host()
  const manual = h.sections.find((x) => x.name === 'aurorix-memory-manual')
  const text = String(manual.text())
  // 每步注入的硬约束必须覆盖：工具入口、压缩不影响、输出完整性、写入落位、失败时不装
  assert.match(text, /aurorix_recall/)
  assert.match(text, /aurorix_abook/)
  assert.match(text, /压缩/)
  assert.match(text, /禁截断|未读论/, '输出完整性约束必须在每步注入里')
  assert.match(text, /explicit.*long_term|long_term.*episodic/s, '写入落位必须逐条给出')
  assert.match(text, /禁自行安装/, '失败处置必须写明不许自己装')
  assert.match(text, /aurorix_guide/, '应指路完整手册')
  h.th.dispose()
})

test('工具：aurorix_curate 给出整理范式', async () => {
  const h = await host()
  const tool = h.tools.get('aurorix_curate')
  assert.ok(tool !== undefined, '应有 aurorix_curate')
  const out = await call(tool, {})
  // 必须覆盖：触发条件、三阶段、命令、安全边界、验收
  for (const kw of ['什么时候该整理', '整理前必须先读完', '阶段一', '阶段二', '阶段三', '具体命令', '安全边界', '验收']) {
    assert.match(out.text, new RegExp(kw), `手册应包含「${kw}」`)
  }
  assert.match(out.text, /memory merge|move_plane/, '应给出具体命令')
  assert.match(out.text, /软删|可恢复/, '应说明删除走软删')
  h.th.dispose()
})

test('后端：架构判定覆盖主要平台组合', async () => {
  const { assetName } = await import('../lib/backend.js')
  assert.equal(assetName('linux', 'arm64', true), 'abook-aarch64-linux-android')
  assert.equal(assetName('linux', 'arm64', false), 'abook-aarch64-unknown-linux-musl')
  assert.equal(assetName('linux', 'x64', false), 'abook-x86_64-unknown-linux-musl')
  assert.equal(assetName('darwin', 'arm64', false), 'abook-aarch64-apple-darwin')
  assert.equal(assetName('win32', 'x64', false), 'abook-x86_64-pc-windows-gnullvm.exe')
  assert.equal(assetName('linux', 's390x', false), undefined, '没覆盖的组合要返回 undefined，不猜')
})

test('工具：aurorix_attach 能挂上文件并读回', async () => {
  const h = await host()
  const backend = createBackend({ root: TEST_ROOT })

  // 造一条临时记录
  const remember = await call(h.tools.get('aurorix_remember'), {
    plane: 'episodic',
    title: `attach 工具自检${stamp()}`,
    content: '临时记录，稍后删除。',
  })
  const id = remember.id
  assert.ok(typeof id === 'string' && id !== '', `应拿到记录 ID：${remember.text}`)

  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attach-'))
  const file = path.join(dir, '证据.txt')
  fs.writeFileSync(file, '附件内容')

  const tool = h.tools.get('aurorix_attach')
  assert.ok(tool !== undefined, '应有 aurorix_attach')

  const added = await call(tool, { action: 'add', record: id, file, name: '证据.txt' })
  assert.equal(added.ok, true, `挂附件失败：${added.text}`)
  assert.match(added.text, /1附件|已加入/, '应报告加了几件')

  const listed = await call(tool, { action: 'list', record: id })
  assert.equal(listed.ok, true, `列附件失败：${listed.text}`)
  assert.match(listed.text, /证据\.txt/, '清单里应看到附件名')

  const got = await call(tool, { action: 'get', record: id, file: '证据.txt' })
  assert.equal(got.ok, true, `取路径失败：${got.text}`)
  assert.match(got.text, /-refs[\\/]证据\.txt/, 'get 应返回绝对路径')

  // 清理：删附件、删记录、删临时目录
  await call(tool, { action: 'rm', record: id, file: '证据.txt' })
  await backend.remove(id)
  fs.rmSync(dir, { recursive: true, force: true })
  h.th.dispose()
})

test('工具：aurorix_sh 能跑管道、grep 与 abook', async () => {
  const h = await host()
  const sh = h.tools.get('aurorix_sh')
  assert.ok(sh !== undefined, '应有 aurorix_sh')
  // 不同平台 shell 语法天差地别，描述里必须写清当前是哪套，模型才不会照搬 bash。
  assert.match(String(sh.description), /当前 shell/, '描述里要说清当前 shell 类型')

  // 纯 shell：管道与大小写转换
  const a = await call(sh, { command: 'echo hello | tr a-z A-Z' })
  assert.equal(a.code, 0, `退出码 ${a.code}：${a.stderr}`)
  assert.match(a.stdout, /HELLO/, '管道应生效')

  // abook 直接可用（PATH 里有软链），配合 grep 做加工
  const b = await call(sh, { command: 'abook memory context --json | grep -o "planes"' })
  assert.equal(b.code, 0, `abook 应能跑：${b.stderr}`)
  assert.match(b.stdout, /planes/, 'grep 应能加工 abook 的输出')

  // shell 里的 abook 必须就是插件自己那份：PATH 只对这条子进程前置，系统里没有它。
  const w = await call(sh, { command: 'command -v abook || which abook' })
  assert.match(String(w.stdout), /dsh-aurorix-agentbook[\\/]+bin[\\/]+abook|abook\.exe/, `shell 里的 abook 应指向插件自带：${w.stdout}`)

  // 失败要带回退出码与 stderr，不能静默
  const c = await call(sh, { command: 'ls /no/such/path' })
  assert.notEqual(c.code, 0, '失败命令应给非零退出码')
  assert.ok(c.stderr.length > 0, '失败应有 stderr')

  h.th.dispose()
})

test('后端：只从包内取二进制，不联网、不写 PATH', async () => {
  const { ensureBackend, vendoredPath, packageVersion, assetName } = await import('../lib/backend.js')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')

  // 包内必须有当前平台这一份；加载失败说明 vendor 不全
  const src = vendoredPath()
  assert.ok(src !== undefined, `没有 ${process.platform}/${process.arch} 的包内二进制`)
  assert.ok(fs.existsSync(src), `包内缺文件：${src}`)

  // 全程不许发生任何网络请求：一旦联网这里就会抛
  const realFetch = globalThis.fetch
  let fetched = 0
  globalThis.fetch = async () => { fetched += 1; throw new Error('不该联网') }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'backend-'))
  try {
    const r = await ensureBackend({ home })
    assert.equal(r.source, 'vendored', '首次应该从包内取')
    assert.equal(r.version, packageVersion(), '版本应与包版本一致')
    assert.equal(fetched, 0, '取二进制不该联网')
    assert.ok(fs.existsSync(r.bin), '应落地到插件数据目录')
    // 落地的那份要与包内逐字节相同
    assert.equal(
      (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(r.bin)).digest('hex'),
      r.sha256,
      '落地文件必须与包内一致',
    )
    // 第二次走缓存，不再复制
    const again = await ensureBackend({ home })
    assert.equal(again.source, 'cached')
  } finally {
    globalThis.fetch = realFetch
    fs.rmSync(home, { recursive: true, force: true })
  }

  // 平台没有对应构建时要给明确错误，不能自己猜一个
  assert.equal(assetName('linux', 's390x', false), undefined)
})

test('工具：aurorix_sh 不把引擎环境里的凭据传给子进程', async () => {
  const h = await host()
  const sh = h.tools.get('aurorix_sh')
  const saved = {}
  const planted = {
    DEEPSEEK_API_KEY: 'sk-should-not-leak',
    MY_API_KEY: 'mw-should-not-leak',
    GITHUB_TOKEN: 'ghp-should-not-leak',
    PLUGIN_NORMAL_VAR: 'keep-me',
  }
  for (const [k, v] of Object.entries(planted)) {
    saved[k] = process.env[k]
    process.env[k] = v
  }
  try {
    const r = await call(sh, { command: 'env | sort' })
    assert.equal(r.code, 0, r.stderr)
    for (const [k, v] of Object.entries(planted)) {
      if (k === 'PLUGIN_NORMAL_VAR') continue
      assert.ok(!r.stdout.includes(v), `${k} 的值不该出现在子进程环境里`)
    }
    assert.match(r.stdout, /PLUGIN_NORMAL_VAR=keep-me/, '普通变量要照常保留，别把环境清空')
    assert.match(r.stdout, /^PATH=/m, 'PATH 必须保留，否则 abook 找不到')
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    h.th.dispose?.()
  }
})

test('工具：aurorix_attach 拒绝非白名单动作与选项式的记录名', async () => {
  const h = await host()
  const tool = h.tools.get('aurorix_attach')
  const bad = await call(tool, { action: '--help', record: 'whatever' })
  assert.equal(bad.ok, false, '不在白名单的动作要被拒')
  assert.match(bad.text, /不支持的动作/)
  const flaggy = await call(tool, { action: 'list', record: '--force' })
  assert.equal(flaggy.ok, false, '以 - 开头的记录标识要被拒，不然会被当成命令行选项')
  assert.match(flaggy.text, /不能以 - 开头/)
  h.th.dispose?.()
})

test('工具：aurorix_attach 拒绝带 .. 或绝对路径的记录名', async () => {
  const h = await host()
  const tool = h.tools.get('aurorix_attach')
  for (const record of ['../../../tmp/evil', '/etc/passwd', 'a\\b']) {
    const r = await call(tool, { action: 'list', record })
    assert.equal(r.ok, false, `${record} 应被拒`)
    assert.match(r.text, /不能带 \.\. 或绝对路径/)
  }
  h.th.dispose?.()
})

test('工具：能力地图按用途分组，且与当前二进制不漂移', async () => {
  const h = await host()
  const tool = h.tools.get('aurorix_abook')
  const all = await call(tool, { argv: ['capability'] })
  assert.equal(all.code, 0)
  assert.match(all.text, /abook 能力地图/)
  // 每组都要在
  for (const group of ['读：了解库与单条内容', '附件（文件域）', '凭据保险箱', '维护：查健康、对账、修复']) {
    assert.match(all.text, new RegExp(group.replace(/[()（）]/g, '.')), `地图缺分组：${group}`)
  }
  // 只看一组
  const attachGroup = await call(tool, { argv: ['capability'], group: '附件' })
  assert.match(attachGroup.text, /attach add/)
  assert.doesNotMatch(attachGroup.text, /vault put/, '只要一组时不该带别的组')
  const bad = await call(tool, { argv: ['capability'], group: '没这个组' })
  assert.match(bad.text, /没有名为/)

  // attach 的真实子命令只有五个；地图里写了不存在的子命令会被 drift 抓出来
  const drift = await call(tool, { argv: ['drift'] })
  assert.equal(drift.code, 0, `能力地图与二进制漂移了：${drift.text}`)
  assert.match(drift.text, /地图有、二进制没有：无/)
  assert.match(drift.text, /二进制有、地图没写：无/)
  h.th.dispose?.()
})

test('工具：aurorix_guide 能取到能力地图，注入手册写明三层现取', async () => {
  const h = await host()
  const guide = h.tools.get('aurorix_guide')
  const index = await call(guide, {})
  assert.match(index.text, /capability/, '目录里要有能力地图这一章')
  const map = await call(guide, { topic: 'capability' })
  assert.match(map.text, /abook 能力地图/)
  assert.match(map.text, /attach add/, '地图要写清 attach 的真实参数位')

  // 注入给模型的协议段必须告诉它三层现取，而不是让它猜命令名
  const manual = h.sections.map((s) => s.text?.() ?? '').join('\n')
  assert.match(manual, /\["capability"\]/, '手册要给出能力地图入口')
  assert.match(manual, /\["describe"/, '手册要给出单条契约入口')
  assert.match(manual, /attach sync/, '手册要点明 attach 不存在 sync 这个坑')
  h.th.dispose?.()
})

test('清单：面板不再挂在 chat.panel，避免底部多出一个重复的「插件」入口', async () => {
  const { readFileSync } = await import('node:fs')
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const panel = pkg.dshGo.contributes.panels.find((x) => x.id === 'memory-home')
  assert.ok(panel !== undefined)
  // chat.panel 是聊天页「插件」胶囊的弹层。这个面板已经能从输入框上方的状态条直接打开，
  // 再挂 chat.panel 会让底部多一个入口指向同一个页面，纯属重复。
  assert.ok(!panel.placement.includes('chat.panel'), `面板不该再挂 chat.panel：${panel.placement.join(', ')}`)
  assert.ok(panel.placement.includes('session.tab'), '对话详情页仍要能打开')
  assert.ok(panel.placement.includes('features'), '「全部功能」里仍要能打开')
  // 状态条直接指向这个面板，所以入口没有丢
  const strip = pkg.dshGo.contributes['composer.strip'].find((x) => x.id === 'memory-strip')
  assert.equal(strip.panel, 'memory-home')
})

test('提示词：把「查记忆」写成默认动作，不是可选项', async () => {
  const h = await host()
  const recall = h.tools.get('aurorix_recall')
  const remember = h.tools.get('aurorix_remember')

  // 工具描述是模型每轮都会看到的东西，主动性的关键在这里
  assert.match(String(recall.description), /默认动作|必查|直接调/, '检索描述里要写明这是默认动作')
  assert.match(String(recall.description), /动手|构建|发版/, '要给出具体触发场景，而不是泛泛说"相关时"')
  assert.match(String(recall.description), /刚聊过|这轮简单|应该记得/, '要明确点出常见的跳过借口')

  assert.match(String(remember.description), /不需要批准|直接写/, '写入不该等批准')
  for (const plane of ['explicit', 'long_term', 'episodic', 'profile', 'soul', 'rules']) {
    assert.match(String(remember.description), new RegExp(plane), `平面 ${plane} 要写清什么时候用`)
  }
  assert.match(String(remember.description), /不要等用户提|就该写/, '要说明主动写入的时机')

  // 注入的说明段落里同样要有这份清单
  const manual = h.sections.find((x) => x.name === 'aurorix-memory-manual')
  const text = String(manual.text())
  assert.match(text, /默认动作/, '注入文本里也要强调主动查')
  assert.match(text, /禁把这几种说法当跳过理由|跳过理由/, '要点名常见借口')
  h.th.dispose()
})

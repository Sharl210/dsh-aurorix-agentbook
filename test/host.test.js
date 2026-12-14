// 宿主层验证：提示词注入、aurorix_recall / aurorix_remember 工具、/memory 系列命令。
// 这些都是合并进来的能力，界面的测试不覆盖它们，必须单独跑。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
const { createTestHost } = await import(join(process.env.DSH_GO_PLUGIN_KIT || join(homedir(), '.dsh/skills/dsh-go-plugin/kit'), 'lib/testing.js'))
import { apply } from '../lib/index.js'
import { attachHost } from '../lib/host.js'
import { createBackend } from '../lib/abook.js'
import { buildSnapshot, foldThemes, librarySignature } from '../lib/snapshot.js'

// 每个测试文件一个独立临时库：测试绝不能碰用户真实的 ~/AgentsBook。
const TEST_ROOT = mkdtempSync(join(tmpdir(), 'agb-test-'))

// AGB_TEST_GUARD：万一哪天有人把 root 传丢了，这句会立刻炸，而不是悄悄写进用户真实的库。
assert.notEqual(join(TEST_ROOT), join(homedir(), 'AgentsBook'), '测试库不能是真实库')
assert.ok(TEST_ROOT.startsWith(tmpdir()), '测试库必须在临时目录下')

// 给空库塞一份基础数据：这些用例本来要验证「有数据时行为对不对」，
// 过去靠真实库里恰好有记录，现在必须自己造，否则改一次库测试就红。
const SEED = createBackend({ root: TEST_ROOT })
assert.equal((await SEED.raw(['memory','paths','--json'])).json.root, TEST_ROOT)
await SEED.write({ plane: 'long_term', title: '记忆库端到端测试说明', body: '这条用来验证召回能带回记录 ID，正文里带「记忆」这个词。', readWhen: '测试召回时' })
await SEED.write({ plane: 'long_term', title: '端到端测试用长期记录', body: 'BODY_MARK_LONGTERM 供检索与标题索引使用。', readWhen: '测试快照时' })
await SEED.write({ plane: 'long_term', title: '端到端测试用第三条', body: '让全量档至少有三条可排。', readWhen: '测试快照时' })
await SEED.write({ plane: 'long_term', title: '插件安装与升级说明', body: '这条正文里带「插件」这个词，供胶囊召回测试命中。' })
await SEED.write({ plane: 'long_term', title: '端到端测试填充四', body: '让摘要档能凑够条数。' })
await SEED.write({ plane: 'long_term', title: '端到端测试填充五', body: '让摘要档能凑够条数。' })
await SEED.write({ plane: 'long_term', title: '端到端测试填充六', body: '让摘要档能凑够条数。' })
await SEED.write({ plane: 'long_term', title: '端到端测试填充七', body: '让摘要档能凑够条数。' })
await SEED.write({ plane: 'long_term', title: '端到端测试填充八', body: '让摘要档能凑够条数。' })
await SEED.write({ plane: 'explicit', title: '端到端测试用要点', body: '短要点，供常驻层测试使用。' })
await SEED.write({ plane: 'rules', title: '端到端测试用硬规则', body: 'BODY_MARK_RULES 规则平面必须在快照里出现。' })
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
    refreshContext(assembly) { return assembly },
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

/** 快照现在走 section；测试统一从这里取，避免各处写 find。 */
function snapshotTextOf(h) {
  const section = h.sections.find((x) => x.name === 'aurorix-memory-snapshot')
  return section === undefined ? '' : String(section.text())
}

function execution(name, text, id = 'test', messageId = stamp()) {
  const callId = 'call-' + stamp(), info = { turn: 1, step: 1 }
  const events = [
    { type: 'turn/start', data: { turn: 1 } }, { type: 'step/start', data: info },
    { type: 'user/message', surfaceOp: 'append', data: { role: 'user', id: messageId, source: { kind: 'user' }, content: [{ type: 'text', text }] } },
    { type: 'tool/call', data: { ...info, name, callId } },
  ]
  const session = { id, header: { id }, seq: events.length, readEvents: async (from, to) => events.slice(from, to) }
  return { agent: { id, status: 'running', session, inbox: { nextTurn: [], nextStep: [] } }, signal: new AbortController().signal, callId, name }
}
const call = (tool, args, text) => tool.execute(args, text ? execution(tool.name, text) : {})

test('刷新失败撤回旧正文，命令、面板、历史和非会话输出一致', async t => {
  const h = harness()
  const th = createTestHost({ dir: here, services: h.services })
  t.after(() => th.dispose())
  let fail = false
  const backend = { root: TEST_ROOT, list: async (plane, opts) => {
    if (fail && plane === 'explicit') return { ok: false, reason: 'mock read failure' }
    return SEED.list(plane, opts)
  } }
  const state = attachHost(th.ctx, { backend, config: {} })
  await state.refresh()
  const context = { agent: { session: { deriveMessages: () => [] } } }
  const history = () => h.contexts[0].text(context)
  const previous = state.injectInfo().text
  assert.ok(previous && history().includes('explicit'))
  fail = true
  const command = () => h.commands.get('memory').handler({ rawInput: 'refresh' })
  assert.equal((await command()).kind, 'error')
  assert.equal(state.injectInfo().text, '')
  assert.notEqual(snapshotTextOf(h), previous)
  assert.match(history(), /unavailable/)
  assert.doesNotMatch(history(), /"explicit"/)
  fail = false
  assert.equal((await command()).kind, 'success')
  assert.equal(state.injectInfo().text, previous)
})

test('提示词：手册与分层快照都注册上了', async () => {
  const h = await host()
  // 手册（语义与工具入口）走 section；快照也走 section——不能走 context。
  // context 是「追加一条 user/message」，只有文本完全不变才不追加，快照一变就永久多留一份；
  // section 进 system/message，宿主用 replace 原地覆盖，永远只有一份。
  assert.deepEqual(h.sections.map((x) => x.name).sort(), ['aurorix-memory-manual', 'aurorix-memory-snapshot'])
  assert.deepEqual(h.contexts.map((x) => x.name), ['aurorix-memory-history'])
  // 快照是异步预热的，等它读到真实数据
  let text = ''
  for (let i = 0; i < 60; i++) {
    text = String(h.sections.find((x) => x.name === 'aurorix-memory-snapshot').text())
    if (/常驻层/.test(text) && !/尚未返回/.test(text)) break
    await wait(250)
  }
  assert.match(text, /短要点，供常驻层测试使用/, `快照应有常驻层正文，实际前 200 字：${text.slice(0, 200)}`)
  assert.match(text, /soul|profile|explicit/)
  h.th.dispose()
})

test('提示词：关掉注入就什么都不注入', async () => {
  const h = await host({ injectSection: false, injectSnapshot: false, injectManual: false })
  assert.equal(h.sections.length, 0, '关掉之后不该有协议段落')
  assert.equal(h.contexts.length, 0, '关掉之后不该有快照')
  h.th.dispose()
})

test('工具：全部注册上了，且带参数 schema', async () => {
  const h = await host()
  assert.deepEqual([...h.tools.keys()].sort(), ['aurorix_abook', 'aurorix_attach', 'aurorix_batch', 'aurorix_curate', 'aurorix_guide', 'aurorix_recall', 'aurorix_remember', 'aurorix_spec'])
  const recall = h.tools.get('aurorix_recall')
  assert.deepEqual(recall.parameters.required, ['query'])
  const remember = h.tools.get('aurorix_remember')
  assert.deepEqual(remember.parameters.required, ['plane', 'title', 'content'])
  h.th.dispose()
})

test('工具：参数 schema 只用网关认识的关键字（uniqueItems 曾让整轮请求 400）', async () => {
  // 真实故障：1.16.0 给数组加了 uniqueItems，自定义网关回
  // "Unimplemented keys: [\"uniqueItems\"]"，整轮请求被拒、重试三次也全失败。
  // schema 是发给模型的 strict schema，超出白名单的关键字会让整轮对话不可用，
  // 所以这里锁死白名单；重复与空值由代码校验兜底，不靠 schema 表达。
  const ALLOWED = new Set(['type', 'description', 'items', 'properties', 'required',
    'enum', 'minimum', 'maximum', 'minItems', 'maxItems', 'additionalProperties'])
  const seen = new Set()
  const walk = (node) => {
    if (Array.isArray(node)) { for (const v of node) walk(v); return }
    if (!node || typeof node !== 'object') return
    for (const [key, value] of Object.entries(node)) {
      if (['properties', 'patternProperties', '$defs', 'definitions'].includes(key)) {
        for (const [name, sub] of Object.entries(value)) {
          seen.add('properties:' + name)
          walk(sub)
        }
        continue
      }
      if (['enum', 'const', 'required', 'default', 'examples', 'description'].includes(key)) continue
      seen.add(key)
      walk(value)
    }
  }
  const h = await host()
  for (const [name, def] of h.tools) {
    walk(def.parameters || {})
    if (def.output && def.output.schema) walk(def.output.schema)
    assert.ok(def.parameters, `${name} 必须有参数 schema`)
    assert.equal(def.parameters.type, 'object', `${name} 顶层必须是 object`)
  }
  const bad = [...seen].filter((key) => !key.startsWith('properties:') && !ALLOWED.has(key))
  assert.deepEqual(bad, [], `这些关键字网关不认，会让整轮请求 400：${bad.join(', ')}`)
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

  const before = snapshotTextOf(h)
  const out = await call(h.tools.get('aurorix_remember'), {
    plane: 'explicit',
    title,
    content: '这是工具写入的正文，用于端到端验证。',
    read_when: '验证工具写入时',
  }, '请记住这条测试信息')
  assert.match(out.text, /已保存 explicit/, `写入应成功：${out.text}`)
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
    text = snapshotTextOf(h)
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

test('快照：常驻层给正文，下三层只给标题', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const built = await buildSnapshot((plane) => backend.list(plane, { limit: 2000, full: true }), {
    includeIndex: true,
    access: { records: () => ({}) },
  })
  assert.match(built.text, /常驻层/)

  // 常驻层（soul / profile / explicit）必须给全量正文。
  assert.match(built.text, /短要点，供常驻层测试使用/, 'explicit 正文必须在快照里')

  // 下三层只出标题：标题在，正文不在。这是分层注入的核心契约，
  // 一旦有人把正文又塞回去，每轮成本会重新涨上去。
  assert.match(built.text, /端到端测试用硬规则/, 'rules 标题必须在索引里')
  assert.match(built.text, /端到端测试用长期记录/, 'long_term 标题必须在索引里')
  assert.ok(!built.text.includes('BODY_MARK_RULES'), 'rules 正文不该被注入')
  assert.ok(!built.text.includes('BODY_MARK_LONGTERM'), 'long_term 正文不该被注入')

  assert.ok(built.stats.index >= 10, `索引应覆盖全部下三层记录，实际 ${built.stats.index}`)
  assert.ok(built.stats.resident >= 1, `常驻层应有记录，实际 ${built.stats.resident}`)
  assert.ok(built.stats.total >= 10, `库里应读到全部记录，实际 ${built.stats.total}`)

  // 不该触到上限：截断会切掉索引尾部，等于静默丢信息。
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

test('工具：凭据专项搜索回传正文，普通召回不匹配凭据正文', async () => {
  const h = await host()
  const raw = h.tools.get('aurorix_abook')
  const marker = 'synthetic-vault-tool-marker'
  try {
    assert.match(raw.description, /先向用户说一句正在查什么/)
    assert.match(raw.description, /不请求授权、不等回复/)
    assert.ok((await SEED.vaultPut({ ident: 'fixture-tool', purpose: '测试项', body: marker, expectedVersion: null })).ok)
    const recall = await call(h.tools.get('aurorix_recall'), { query: marker })
    assert.match(recall.text, /^未命中/)
    const hit = await call(raw, { argv: ['vault', 'search', '--stdin', '--json'], stdin: marker })
    assert.equal(hit.code, 0, hit.text)
    assert.equal(JSON.parse(hit.text).items[0].body, marker)
  } finally {
    await SEED.vaultRm('fixture-tool')
    h.th.dispose()
  }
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
  const argv = ['memory', 'read', '--id', big.record.id, '--json']
  const out = await call(runCmd, { argv, view: 'raw' })
  assert.notEqual(out.code, 0)
  assert.match(out.text, /超过/)
  const page = JSON.parse((await call(runCmd, { argv, content_offset: 9, content_limit: 80 })).text)
  assert.equal(page.next_content_offset, 89)
  assert.equal(page.content_total, 220 * 1024)
  assert.equal(page.content, 'x'.repeat(80))
  assert.ok((await backend.remove(big.record.id, big.record.revision)).ok)
  h.th.dispose()
})

test('工具：非 memory read 命令带默认分段参数必须照常成功', async () => {
  const h = await host()
  const runCmd = h.tools.get('aurorix_abook')
  // 2026-12-14 现场故障形态：模型照 schema 默认值把 content_offset/content_limit
  // 一起带上，describe、capability、state 直接被判"正文分段仅适用于 memory read"，
  // 于是换个写法重试，陷入失败循环。这些命令必须照常成功。
  const defaults = { content_offset: 0, content_limit: 8192, view: 'compact' }
  for (const argv of [['describe', 'vault'], ['capability'], ['state'], ['commands'], ['memory', 'list']]) {
    const out = await call(runCmd, { argv, ...defaults })
    assert.equal(out.code, 0, `${argv.join(' ')} 带默认分段参数应成功，实际 ${out.code}：${out.text.slice(0, 160)}`)
    assert.doesNotMatch(out.text, /正文分段仅适用于/, `${argv.join(' ')} 不该再报分段错误`)
  }
  // 非 memory read 命令连越界值也一并忽略：这些参数对它没有意义，
  // 拿它报错只会换来又一轮重试。
  const ignored = await call(runCmd, { argv: ['describe', 'vault'], content_limit: 0 })
  assert.equal(ignored.code, 0, `非分段命令不该因 content_limit 失败：${ignored.text.slice(0, 160)}`)
  h.th.dispose()
})

test('工具：偏移越过正文末尾返回空段而不是参数错误', async () => {
  const h = await host()
  const backend = createBackend({ root: TEST_ROOT })
  const rec = await backend.write({ plane: 'long_term', title: '越界偏移测试记录', body: '短正文' })
  assert.equal(rec.ok, true, `造记录失败：${rec.reason}`)
  const runCmd = h.tools.get('aurorix_abook')
  const out = await call(runCmd, {
    argv: ['memory', 'read', '--id', rec.record.id, '--json'],
    content_offset: 999,
  })
  assert.equal(out.code, 0, `越界偏移不该报错：${out.text.slice(0, 160)}`)
  const page = JSON.parse(out.text)
  assert.equal(page.content, '')
  assert.equal(page.content_total, 3)
  assert.equal(page.next_content_offset, null)
  assert.ok((await backend.remove(rec.record.id, rec.record.revision)).ok)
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

test('提示词：保存有明确条件，不承诺默认写入', async () => {
  const h = await host()
  const text = h.sections.find(s => s.name === 'aurorix-memory-manual').text()
  assert.match(text, /明示|明确/)
  assert.match(text, /记住|记下来/)
  assert.doesNotMatch(text, /默认动作|就该写|顺手写|不需要批准|不需要任何人批准/)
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

  for (const topic of ['tools', 'preload', 'write', 'integrity', 'maintenance', 'root', 'capability', 'cli']) {
    const out = await call(tool, { topic })
    assert.ok(out.text.length > 40)
    assert.doesNotMatch(out.text, /宁多一条|宁可多写|MEMORY_WRITE_ENCOURAGEMENT|MCP_ATTACH_BOOTSTRAP_GATE/)
  }

  const bad = await call(tool, { topic: '不存在' })
  assert.match(bad.text, /可用：/, '未知章节应列出可用项')
  h.th.dispose()
})

test('工具：各维护规范不会退回旧自动写入策略', async () => {
  const h = await host()
  const { text } = await call(h.tools.get('aurorix_curate'), {})
  for (const word of ['aurorix_batch', '预演', '恢复']) assert.ok(text.includes(word), word)
  for (const name of ['curation', 'maintenance', 'promote']) assert.equal((await call(h.tools.get('aurorix_spec'), { name })).text, text)
  const ulw = await call(h.tools.get('aurorix_spec'), { name: 'ulw' })
  assert.doesNotMatch(ulw.text, /先落对应平面/)
  assert.match(ulw.text, /只在回复中转呈/)
  assert.equal((await call(h.tools.get('aurorix_guide'), { topic: 'maintenance' })).text, text)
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
  }, '请记下来')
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

  const added = await call(tool, { action: 'add', record: id, file, name: '证据.txt' }, '把这张截图作为附件保存到这条记忆')
  assert.equal(added.ok, true, `挂附件失败：${added.text}`)
  assert.match(added.text, /1附件|已加入/, '应报告加了几件')

  const listed = await call(tool, { action: 'list', record: id })
  assert.equal(listed.ok, true, `列附件失败：${listed.text}`)
  assert.match(listed.text, /证据\.txt/, '清单里应看到附件名')

  const got = await call(tool, { action: 'get', record: id, file: '证据.txt' })
  assert.equal(got.ok, true, `取路径失败：${got.text}`)
  assert.match(got.text, /-refs[\\/]证据\.txt/, 'get 应返回绝对路径')

  // 清理：删附件、删记录、删临时目录
  assert.ok((await call(tool, { action: 'rm', record: id, file: '证据.txt' }, '删除这条记忆的附件')).ok)
  assert.ok((await backend.remove(id, (await backend.read(id)).record.revision)).ok)
  fs.rmSync(dir, { recursive: true, force: true })
  h.th.dispose()
})

test('工具：没有通用 Shell，原生 CLI 不能从模型工具写入', async () => {
  const h = await host()
  assert.ok(!h.tools.has('aurorix_sh'))
  for (const argv of [['memory', 'write'], ['memory','delete'], ['memory','add'], ['memory','move-plane'], ['attach','rm'], ['vault','put'], ['init'], ['doctor','--fix'], ['--json','memory','write'], ['memory','list','--out=x'], ['memory','list','delete'], ['state','--root=x'], ['memory','list','--limit','--force']]) {
    assert.equal((await call(h.tools.get('aurorix_abook'), { argv })).code, 2, argv.join(' '))
  }
  h.th.dispose()
})

test('工具：真实用户明示才写；伪造参数、否定、讨论和重复都不写', async () => {
  const h = await host()
  const tool = h.tools.get('aurorix_remember')
  const args = { plane: 'explicit', title: stamp(), content: '模拟内容' }
  for (const text of [undefined, '整理记忆库', '记住这个按钮应该换位置吗？', '不要记住', '我希望只有说记住的时候才记', '修复这个问题']) {
    assert.equal((await call(tool, { ...args, userMessage: '记下来' }, text)).id, '')
  }
  assert.equal((await SEED.search(args.title, 1)).total, 0)
  const exec = execution(tool.name, '记住')
  const both = await Promise.all([tool.execute(args, exec), tool.execute(args, exec)])
  assert.equal(both.filter(r => r.id).length, 1, JSON.stringify(both))
  assert.equal((await SEED.search(args.title, 2)).total, 1)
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

test('批量：读不写、整理不能删，预演与执行均重验用户意图和会话', async () => {
  const h = await host()
  const batch = h.tools.get('aurorix_batch')
  const run = async (args, text, session, messageId = 'human-1') => JSON.parse((await batch.execute(args, text ? execution(batch.name, text, session, messageId) : {})).text)
  const ids = [(await SEED.write({ plane: 'long_term', title: stamp(), body: '批处理测试' })).record.id]
  assert.ok((await run({ action: 'read', ids })).ok)
  assert.equal((await run({ action: 'delete', ids }, '整理记忆库')).ok, false)
  assert.equal((await run({ action: 'delete', plane: 'long_term' }, '删除这条记忆')).ok, false)
  assert.equal((await run({ action: 'delete', plane: 'explicit' }, '清空下三层的记忆')).ok, false)
  const protectedId = (await SEED.list('explicit')).items[0].id
  assert.equal((await run({ action: 'delete', ids: [protectedId] }, '清空下三层的记忆')).ok, false)
  assert.ok((await run({ action: 'delete', ids }, '清空下三层的记忆')).plan)
  const old = await run({ action: 'delete', ids }, '删除这条记忆')
  assert.ok(old.plan)
  assert.equal((await run({ action: 'delete', apply: true, plan: old.plan }, '删除这条记忆', 'test', 'other-human')).ok, false)
  const legacy = (await SEED.write({ plane: 'long_term', title: stamp(), body: '旧版本样本' })).record
  assert.ok((await SEED.raw(['memory', 'delete', `--id=${legacy.id}`, '--expect-revision=1', '--json'])).ok)
  for (const [action, text, targets] of [['delete','删除这条记忆',ids],['restore','恢复这条记忆',[legacy.id]]]) {
    const preview = await run({ action, ids: targets }, text)
    assert.ok(preview.plan, JSON.stringify(preview))
    assert.equal((await SEED.read(targets[0])).record.status, action === 'delete' ? 'active' : 'deleted')
    const apply = { action, plan: preview.plan, apply: true }
    assert.equal((await run(apply)).ok, false)
    assert.equal((await run(apply, text, 'other')).ok, false)
    assert.equal((await run(apply, text)).changed, 1)
    const after = await SEED.read(targets[0])
    if (action === 'delete') assert.equal(after.code, 'not_found')
    else assert.equal(after.record.status, 'active')
    assert.equal((await run(apply, text)).ok, false)
  }
  h.th.dispose()
})

test('确认只用相邻的原删除页，不能换对象、刷新旧版本或跳过撤销', async t => {
  const h = await host()
  t.after(() => h.th.dispose())
  const tool = h.tools.get('aurorix_batch')
  const next = () => {
    const log = [], id = stamp()
    const session = { id, header: { id }, get seq() { return log.length }, readEvents: async (a, b) => log.slice(a, b) }
    return async (text, args, end = 'completed') => {
      const exec = execution(tool.name, text, id)
      const events = await exec.agent.session.readEvents(0, 4)
      if (text && log.length) log.push({ type: 'turn/end', data: { reason: { kind: end } } })
      log.push(...(text ? events : events.slice(-1)))
      exec.agent.session = session
      return JSON.parse((await tool.execute(args, exec)).text)
    }
  }
  const make = async () => (await SEED.write({ plane: 'long_term', title: stamp(), body: '相邻消息确认测试' })).record.id
  const a = await make(), b = await make()
  const preview = (...ids) => ({ action: 'delete', ids })
  const apply = p => ({ action: 'delete', plan: p.plan, apply: true })
  const run = next()
  const p = await run('删除这条记忆', preview(a))
  assert.ok(p.plan)
  assert.equal((await run('我授权你删除这条记忆', preview(b))).ok, false)
  assert.equal((await run(null, { ...apply(p), plan: 'not-that-page' })).ok, false)
  assert.ok((await SEED.update({ id: a, revision: 1, body: '在确认之前变更' })).ok)
  const again = await run(null, preview(a))
  assert.equal(again.plan, p.plan)
  assert.equal(again.items[0].revision, 1)
  assert.equal((await run(null, apply(p))).items[0].result, 'conflict')
  assert.equal((await run(null, apply(p))).ok, false)
  for (const word of ['好', '可以', '继续', '确认', '我授权', '同意', '只看一下', '确认软删除', '先别删', '确认删除？']) {
    const turn = next()
    const first = await turn('删除这条记忆', preview(a))
    assert.ok(first.plan)
    assert.equal((await turn(word, apply(first))).ok, false, word)
    assert.equal((await turn('确认删除', apply(first))).ok, false, word)
  }
  const interrupted = next()
  const before = await interrupted('删除这条记忆', preview(a))
  assert.equal((await interrupted('确认删除', apply(before), 'cancelled')).ok, false)
  const withdrawn = next()
  const original = await withdrawn('删除这条记忆', preview(a))
  assert.equal((await withdrawn('取消', apply(original))).ok, false)
  assert.equal((await withdrawn('确认删除这条记忆', preview(b))).ok, false)
  const expiring = next()
  const old = await expiring('删除这条记忆', preview(a))
  const clock = t.mock.method(Date, 'now', () => Date.parse(old.expires_at))
  assert.equal((await expiring('确认删除这条记忆', preview(b))).ok, false)
  clock.mock.restore()
  const multi = next()
  assert.ok((await multi('删除这条记忆', preview(a))).plan)
  const last = await multi(null, preview(b))
  assert.ok(last.plan)
  assert.equal((await multi('确认删除', apply(last))).ok, false)
  const scoped = next()
  assert.equal((await scoped(`删除记忆 ${a}`, preview(b))).ok, false)
  assert.equal((await scoped('删除这两条记忆', preview(a))).ok, false)
  assert.equal((await scoped('把这两条记忆都删了', preview(a))).ok, false)
  assert.equal((await scoped('清空记忆库 rules', preview(a))).ok, false)
  assert.equal((await scoped('删除所有关于蓝色的记忆', { action: 'delete', plane: 'long_term' })).ok, false)
  assert.equal((await SEED.read(a)).record.content, '在确认之前变更')
  assert.equal((await SEED.read(b)).record.status, 'active')
  const ready = await scoped('我授权删除这两条记忆', preview(a, b))
  assert.ok(ready.plan, JSON.stringify(ready))
  assert.equal((await scoped('确认永久删除', apply(ready))).changed, 2)
  for (const id of [a, b]) assert.equal((await SEED.read(id)).code, 'not_found')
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

  assert.doesNotMatch(map.text, /宁多一条|顺手写/)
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

test('工具不再鼓励全面检索或自动写回', async () => {
  const h = await host()
  for (const tool of h.tools.values()) assert.doesNotMatch(tool.description, /默认动作|就该写|写回去|宁多一条|必须召回|主动写入/)
  assert.match(h.tools.get('aurorix_remember').description, /当前用户直接明确/)
  h.th.dispose()
})

// ── 注入的缓存友好性与可见性 ─────────────────────────────────────────
// 背景：快照是一段 25KB 的文本，作为对话尾部的一条消息送给模型。宿主发现文本没变
// 就不追加新消息；一旦每轮都重建，历史里会越积越多，前缀缓存也跟着反复失效。
// 所以「库没变就不重建」是这套设计能不能用的前提，必须锁住。

test('注入：库没变时快照逐字节相同，库变了才更新', async () => {
  const h = await host()
  const feed = h.th.subscribe('memory-home', { sessionId: 'inject-stability' })
  feed.settled
  // 等首份快照建出来。注意：快照没建好时 text() 返回的是「首次读取尚未返回」占位文本，
  // 所以不能拿「非空」当就绪信号——必须等到真内容出现，否则后面全是假通过。
  const ready = async () => {
    for (let i = 0; i < 100; i++) {
      const now = snapshotTextOf(h)
      if (now !== '' && !now.includes('首次读取尚未返回')) return now
      await new Promise((r) => setTimeout(r, 100))
    }
    return ''
  }
  const text = await ready()
  assert.notEqual(text, '', '首份快照要能建出来')

  // 不写库，再取一次：必须逐字节一致，否则宿主会把它当成新内容追加一条
  assert.equal(snapshotTextOf(h), text, '库没变时快照必须逐字节相同')

  // 写一条：快照必须变，模型才看得到新记忆
  const remember = h.tools.get('aurorix_remember')
  await call(remember, { plane: 'long_term', title: '快照更新验证', content: '这条写进去之后快照内容必须有变化。' }, '记住这条测试信息')
  let after = text
  for (let i = 0; i < 80; i++) {
    after = snapshotTextOf(h)
    if (after !== text) break
    await new Promise((r) => setTimeout(r, 100))
  }
  assert.notEqual(after, text, '写库之后快照要跟着变，否则模型读不到新记忆')
  h.th.dispose()
})

test('注入：库指纹能识别写入，且不随读取次数变化', async () => {
  const h = await host()
  const before = librarySignature(TEST_ROOT)
  assert.notEqual(before, '', '空库也要给一个确定的指纹，不能是空字符串')
  assert.equal(librarySignature(TEST_ROOT), before, '没写库时反复取指纹必须一致')

  const remember = h.tools.get('aurorix_remember')
  const args = { plane: 'explicit', title: '指纹变化验证', content: '写完指纹应当变化。' }
  assert.equal((await call(remember, args)).id, '')
  assert.equal(librarySignature(TEST_ROOT), before)
  assert.ok((await call(remember, args, '请记下来')).id)
  assert.notEqual(librarySignature(TEST_ROOT), before, '写库之后指纹必须变化')
  // 指纹只看文件元信息，不读正文：1200 个文件应当远快于读全库
  const at = Date.now()
  librarySignature(TEST_ROOT)
  const ms = Date.now() - at
  assert.ok(ms < 500, `指纹计算 ${ms}ms，明显慢于预期`)
  h.th.dispose()
})

test('注入：面板能看到注入大小，数据包不超宿主上限', async () => {
  const h = await host()
  const feed = h.th.subscribe('memory-home', { sessionId: 'inject-panel' })
  feed.settled
  let inject
  for (let i = 0; i < 80; i++) {
    inject = feed.data?.inject
    if (inject?.on === true && inject?.kb !== undefined) break
    await new Promise((r) => setTimeout(r, 100))
  }
  // 这一条是「没有及时响应」的真根因：早前把 25KB 全文塞进面板数据，
  // 整份数据 63KB 超过宿主 32KB 上限被拒收，面板就显示成没数据。
  assert.deepEqual(feed.errors, [], '面板数据不能被宿主拒收')
  assert.equal(inject?.on, true, '面板要如实显示正在注入')
  assert.ok(Number(inject.kb) > 0, '要给出真实的注入体积')
  assert.ok(!String(inject.note).includes('未启用'), '不能显示成未启用')

  // 摘要里不能带正文：正文只走详情页
  const bytes = Buffer.byteLength(JSON.stringify(feed.data), 'utf8')
  assert.ok(bytes < 32768, `面板数据 ${bytes} 字节不能超过宿主 32KB 上限`)
  assert.equal(inject.text, undefined, '数据包里不该有快照全文')
  feed.stop()
  h.th.dispose()
})

test('注入：回合脚注显示注入量，全文详情只读', async () => {
  const h = await host()
  const note = h.th.subscribe('memory-inject', { sessionId: 'note-s', turnId: 'turn-7' })
  await note.settled
  // 脚注可能在快照建好前就先订阅了；快照就绪后会自动补发，所以这里等它出现。
  let text = ''
  for (let i = 0; i < 100; i++) {
    text = String(note.data?.['turn-7']?.text ?? '')
    if (text !== '') break
    await new Promise((r) => setTimeout(r, 100))
  }
  assert.deepEqual(note.errors, [])
  assert.match(text, /记忆注入/, '快照就绪后脚注要补发，说明这轮注入了什么')
  assert.ok(text.length <= 16, `脚注每段最多 16 字，实际 ${text.length}`)
  note.stop()

  // 点「查看注入全文」进详情，必须是只读的（注入内容不是库里的记录，不能编辑）
  await h.th.invoke('memory-home', { surface: 'panel', action: 'inject-detail', scope: { sessionId: 'note-s' } })
  const detail = await h.th.view('memory-home', { sessionId: 'note-s' })
  const json = JSON.stringify(detail.view)
  assert.ok(detail.stats.bytes < 32768, '详情视图也不能超上限')
  assert.ok(!json.includes('detail-edit'), '注入全文不提供编辑入口')
  assert.ok(json.includes('detail-copy'), '要能复制出来')
  h.th.dispose()
})

// ── 注入体积与历史堆积：这几个数是「每轮重发」的成本，不能随便放大 ──────────

test('注入：历史差量与非会话快照分别注册，不把全量落两份', async () => {
  const h = await host()
  const context = { agent: { session: { deriveMessages: () => [] } } }
  assert.equal(h.contexts.length, 1)
  const section = h.sections.find((x) => x.name === 'aurorix-memory-snapshot')
  assert.equal(section.text(context), '')
  h.th.dispose()
})

test('注入：快照体积有上限，且明显小于旧版', async () => {
  const h = await host()
  let text = ''
  for (let i = 0; i < 60; i++) {
    text = snapshotTextOf(h)
    if (/常驻层/.test(text) && !/尚未返回/.test(text)) break
    await wait(250)
  }
  const bytes = Buffer.byteLength(text, 'utf8')
  // 上限来自 maxContextBytes 默认值；实际值也应显著低于旧版的 60KB。
  assert.ok(bytes > 0, '快照不该是空的')
  assert.ok(bytes <= 48000, `快照超出默认上限：${bytes} 字节`)
  h.th.dispose()
})

test('注入：检索一次记忆不会因此改变快照（否则用记忆=上下文变胖）', async () => {
  const h = await host()
  let before = ''
  for (let i = 0; i < 60; i++) {
    before = snapshotTextOf(h)
    if (/常驻层/.test(before) && !/尚未返回/.test(before)) break
    await wait(250)
  }
  assert.notEqual(before, '', '首份快照要能建出来')

  // 检索会 bump 命中数。命中数分档之后，小幅变化不该改变排序，
  // 否则「用记忆 → 排序变 → 快照变 → 宿主多留一份」是个自激励的环。
  const recall = h.tools.get('aurorix_recall')
  for (let i = 0; i < 3; i++) await call(recall, { query: '记忆', limit: 5 })
  const after = snapshotTextOf(h)
  assert.equal(after, before, '三次检索不该改变快照文本')
  h.th.dispose()
})

test('注入：说明文本不再重复讲同一件事', async () => {
  const h = await host()
  const texts = h.sections.map((x) => String(x.text())).join('\n')
  // 以前 protocol 与 manual 各讲一遍同一套规则，白占 8.4KB。
  // 现在只留一份手册，协议段落默认关闭。
  assert.ok(!h.sections.some((x) => x.name === 'aurorix-memory'), '不该再单独注协议段落')
  assert.match(texts, /aurorix_recall/)
  assert.ok(Buffer.byteLength(texts, 'utf8') < 12000, '说明文本应保持紧凑')
  h.th.dispose()
})

// 主题簇折叠：分组来自 `abook memory themes`，插件只负责渲染和「谁被折进去了」这本账。
//
// 这几条守住三件事，缺一条就说明折叠在丢信息：
//   1. 折叠掉的 + 逐条列出的 = 平面总数（没有人凭空消失）；
//   2. rules 永远纯标题（规则名本身就是索引，藏进簇里等于藏规则）；
//   3. 主题算不出来时必须看得见，标题原样保留，不能静默变成「没有主题」。
test('快照：主题簇折叠不丢条目，折叠数加列出数等于平面总数', () => {
  const rows = [
    { id: 'a', plane: 'long_term', title: '第一条与主题有关的长期记录标题' },
    { id: 'b', plane: 'long_term', title: '第二条与主题有关的长期记录标题' },
    { id: 'c', plane: 'long_term', title: '不参与主题折叠的第三条标题' },
    { id: 'd', plane: 'long_term', title: '不参与主题折叠的第四条标题' },
  ]
  const clusters = [
    { id: 'theme-1', phrase: '同一主题', members: [{ id: 'a', plane: 'long_term' }, { id: 'b', plane: 'long_term' }] },
  ]
  const { folds, ownerOf } = foldThemes(rows, clusters)
  assert.equal(folds.length, 1)
  assert.equal(folds[0].count, 2)
  assert.deepEqual([...ownerOf.keys()].sort(), ['a', 'b'])
  // 没被折进去的两条仍然由调用方逐条列出：折叠 + 列出 = 4。
  assert.equal(ownerOf.size + rows.filter((r) => !ownerOf.has(r.id)).length, rows.length)
})

test('快照：跨平面的簇可从共同主题区完整展开，规则不能进入簇', () => {
  const rows = [
    { id: 'a', plane: 'long_term', title: '共同主题的长期记录补充说明，内容足够长以折叠' },
    { id: 'b', plane: 'long_term', title: '共同主题的另一条长期记录补充说明' },
    { id: 'c', plane: 'episodic', title: '共同主题的事件记录补充说明，内容足够长以折叠' },
    { id: 'r', plane: 'rules', title: '规则保持原有标题' },
  ]
  const mixed = [{ id: 'theme-x', phrase: '跨层主题', members: [
    { id: 'a', plane: 'long_term' }, { id: 'c', plane: 'episodic' },
  ] }]
  const { folds, ownerOf } = foldThemes(rows, mixed)
  assert.deepEqual(folds, [{ id: 'theme-x', phrase: '跨层主题', count: 2 }])
  assert.deepEqual([...ownerOf.keys()], ['a', 'c'])
  assert.equal(foldThemes(rows, [{ ...mixed[0], members: [...mixed[0].members, rows[3]] }]).folds.length, 0)
  assert.equal(foldThemes(rows, [{ ...mixed[0], members: [...mixed[0].members, rows[0]] }]).folds.length, 0)
})

test('快照：独占分配，大簇先占，成员不会被重复计入两簇', () => {
  const rows = ['a', 'b', 'c'].map((id) => ({ id, plane: 'long_term', title: `${id} 一个足够长的记录标题，检查折叠后仍能读回对应原文` }))
  const clusters = [
    { id: 't-small', phrase: '小簇', members: [{ id: 'a', plane: 'long_term' }, { id: 'b', plane: 'long_term' }] },
    { id: 't-big', phrase: '大簇', members: [
      { id: 'a', plane: 'long_term' }, { id: 'b', plane: 'long_term' }, { id: 'c', plane: 'long_term' },
    ] },
  ]
  const { folds, ownerOf } = foldThemes(rows, clusters)
  assert.equal(folds.length, 1, '被占走的成员不该再成第二簇')
  assert.equal(folds[0].phrase, '大簇', '大的先占')
  assert.equal(ownerOf.size, 3)
})

test('快照：库里有主题簇时按簇折叠，未分组条目仍逐条列出', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  // 三条同主题 + 一条孤立：孤立的必须还能在文本里看到标题。
  for (const n of ['甲', '乙', '丙']) {
    await backend.write({ plane: 'long_term', title: `themetest 同主题${n}：这条较长的测试记录代表原本需要逐条注入的标题，折叠后仍须能够打开对应原文`, body: `正文${n}`, readWhen: '' })
  }
  await backend.write({ plane: 'long_term', title: 'themetest 孤立一条', body: '正文', readWhen: '' })

  const built = await buildSnapshot((plane) => backend.list(plane, { limit: 2000, full: true }), {
    includeIndex: true,
    access: { records: () => ({}) },
    themes: async () => {
      const list = await backend.list('long_term', { limit: 2000, full: false })
      const rows = list.items.filter((x) => String(x.title).startsWith('themetest 同主题'))
      return {
        ok: true,
        supportsCluster: true,
        clusters: [{
          id: 'theme-a1b2c3d4e5f6',
          phrase: 'themetest 同主题',
          members: rows.map((r) => ({ id: String(r.id), plane: 'long_term' })),
        }],
        unclustered: [],
        stats: {},
      }
    },
  })

  assert.match(built.text, /句云（长期事实与事件）\*\*：themetest 同主题#1/, '应出现带编号的折叠标签')
  assert.match(built.text, /\["theme-open","[a-f0-9]{12}","编号"\]/)
  assert.deepEqual(built.themeRefs.ids, ['theme-a1b2c3d4e5f6'])
  assert.match(built.text, /themetest 孤立一条/, '未分组条目必须仍逐条列出')
  assert.ok(!/themetest 同主题甲/.test(built.text), '被折进去的条目不该再逐条出现')
  assert.equal(built.stats.folded, 3, `折叠数应为 3，实际 ${built.stats.folded}`)
})

test('快照：主题算不出来时明确报出原因，标题全部保留', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const built = await buildSnapshot((plane) => backend.list(plane, { limit: 2000, full: true }), {
    includeIndex: true,
    access: { records: () => ({}) },
    themes: async () => ({ ok: false, unavailable: true, reason: '没有命令 theme-members' }),
  })
  assert.match(built.text, /主题簇不可用：没有命令 theme-members/, '失败原因必须可见')
  assert.match(built.text, /标题已全部逐条列出/, '必须说明标题没丢')
  assert.match(built.text, /端到端测试用长期记录/, '标题照常逐条出现在索引里')
  // rules 不受主题影响：它本来就不折叠。
  assert.match(built.text, /端到端测试用硬规则/)
})

test('快照：同一份库两次构建产出完全相同的文本', async () => {
  const backend = createBackend({ root: TEST_ROOT })
  const make = () => buildSnapshot((plane) => backend.list(plane, { limit: 2000, full: true }), {
    includeIndex: true,
    access: { records: () => ({}) },
    themes: async () => {
      const list = await backend.list('long_term', { limit: 2000, full: false })
      const rows = list.items.filter((x) => String(x.title).startsWith('themetest 同主题'))
      return {
        ok: true,
        clusters: [{
          id: 'theme-a1b2c3d4e5f6',
          phrase: 'themetest 同主题',
          members: rows.map((r) => ({ id: String(r.id), plane: 'long_term' })),
        }],
        unclustered: [],
        stats: {},
      }
    },
  })
  const a = await make()
  const b = await make()
  assert.equal(a.text, b.text, '同一份库两次构建必须产出完全相同的文本')
  assert.equal(a.stats.folded, b.stats.folded)
})

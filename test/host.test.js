// 宿主层验证：提示词注入、aurorix_recall / aurorix_remember 工具、/memory 系列命令。
// 这些都是合并进来的能力，界面的测试不覆盖它们，必须单独跑。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTestHost } from '../../../../skills/dsh-go-plugin/kit/lib/testing.js'
import { apply } from '../lib/index.js'
import { createBackend } from '../lib/abook.js'
import { buildSnapshot } from '../lib/snapshot.js'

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
  await apply(th.ctx, config)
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
  assert.deepEqual([...h.tools.keys()].sort(), ['aurorix_abook', 'aurorix_attach', 'aurorix_curate', 'aurorix_guide', 'aurorix_recall', 'aurorix_remember', 'aurorix_spec'])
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
  const backend = createBackend()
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
  const backend = createBackend()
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
  const backend = createBackend()
  const built = await buildSnapshot((plane) => backend.list(plane, { limit: 2000, full: true }), {
    fullCount: 3,
    briefCount: 4,
    indexCount: 20,
    access: { records: () => ({}) },
  })
  assert.match(built.text, /常驻层/)
  assert.ok(built.stats.full === 3, `全量档应正好 3 条，实际 ${built.stats.full}`)
  assert.ok(built.stats.brief >= 4, `摘要档至少 4 条，实际 ${built.stats.brief}`)
  assert.ok(built.stats.total > 100, '库里应读到全部记录')
  // rules 有保底档：即使排名靠后也要有摘要，不能只剩标题
  assert.match(built.text, /rules 硬约束/, '规则平面必须在快照里出现')
  // 默认参数下不该触到上限：截断会切掉索引尾部，等于静默丢信息。
  assert.ok(!built.text.endsWith('…'), '默认参数下快照不应被截断')
  assert.ok(Buffer.byteLength(built.text, 'utf8') < 96000, '快照应在上限内')
})

test('快照：字节上限不会被半个码点截断', async () => {
  const backend = createBackend()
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
  // 这条会输出 1.4 MB，必须被拒收而不是切一半
  const out = await call(h.tools.get('aurorix_abook'), { argv: ['memory', 'list', '--plane', 'long_term', '--limit', '400', '--full', '--json'] })
  assert.match(out.text, /超过单次上限|--limit|--page/, `超限应给分页建议：${out.text.slice(0, 160)}`)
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
  const backend = createBackend()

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

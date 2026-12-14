// 真实宿主入口：AgentLoop → ToolsService(native) → attachHost 注册的 aurorix_batch。
// 模型由本地脚本 adapter 顶替，库是临时目录里的真实内置后端；不读个人库、不改 profile。
//
// 覆盖用户实际遇到的四件事：
//   1) 只读调用夹带 set:{title,content,read_when} 与 to_plane（截图里模型多写的参数）
//      不能失败，结果要回 ignored_fields；
//   2) 明确指令“我授权你删除这条记忆”在同一轮预演 + 应用后永久删除（read → not_found），
//      同一 plan 不能重放；
//   3) “删除这条记忆”预演，下一轮用户消息“确认删除”用同一 plan 永久删除，之后不能重放；
//   4) 取消、或中间夹一条无关消息之后再确认，都不能删。
//
// 默认用仓库源码；要交叉验证已安装的版本：
//   AGB_PACKAGE_DIR=/root/.dsh/profiles/web/node_modules/dsh-aurorix-agentbook \
//     node --test test/batch-runtime.test.js
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 插件代码从哪个目录取：默认本仓库，设 AGB_PACKAGE_DIR 可指向已安装包。
const repo = await realpath(fileURLToPath(new URL('..', import.meta.url)))
const packageDir = await realpath(process.env.AGB_PACKAGE_DIR || repo)
const runtimeModules = process.env.DSH_RUNTIME_MODULES || '/opt/dsh/node_modules'
const runtimeEntry = (name) => join(runtimeModules, '@deepseek-ai', name, 'lib', 'index.js')
const skip = !process.env.DSH_RUNTIME_MODULES && !existsSync(runtimeEntry('dsh-agent-loop'))
  ? '找不到已安装的 DSH 运行时；用 DSH_RUNTIME_MODULES 指向它的 node_modules' : false
const PROVIDER = 'agb-batch-runtime-local'
const pkgLoad = (file) => import(pathToFileURL(join(packageDir, file)).href)
const runtimeLoad = (name) => import(pathToFileURL(runtimeEntry(name)).href)

/** HOME / DSH_HOME / ABOOK_ROOT / TMPDIR / ABOOK_BIN 全部隔离，先核对绝对路径再造数据。 */
async function isolate(t, rootName) {
  const tempRoot = await realpath(tmpdir())
  const base = await realpath(await mkdtemp(join(tempRoot, `agb-batch-runtime-${rootName}-`)))
  const keys = ['HOME', 'DSH_HOME', 'ABOOK_ROOT', 'TMPDIR', 'ABOOK_BIN']
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  const home = join(base, 'home')
  const root = join(base, 'library')
  process.env.HOME = home
  process.env.DSH_HOME = join(base, 'dsh-home')
  process.env.ABOOK_ROOT = root
  process.env.TMPDIR = base
  delete process.env.ABOOK_BIN
  assert.equal(await realpath(base), base)
  assert.equal(dirname(base), tempRoot)
  assert.match(basename(base), /^agb-batch-runtime-[\w-]+$/)
  assert.notEqual(root, join(homedir(), 'AgentsBook'), '隔离库不能是真实库')
  assert.ok(root.startsWith(base), '隔离库必须在临时目录下')
  return {
    base, home, root,
    async restore() {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      assert.equal(await realpath(base), base)
      assert.ok(base.startsWith(tempRoot))
      await rm(base, { recursive: true, force: true })
    },
  }
}

/**
 * 装配真实运行时：cordis + AgentLoop + ToolsService + 内置 native 执行器 + attachHost。
 * 每个测试一套独立库和会话，互不共享记录。
 */
async function setup({ base, signal, label }) {
  const [{ createBackend }, { attachHost }] = await Promise.all([pkgLoad('lib/abook.js'), pkgLoad('lib/host.js')])
  const [
    { Context }, { AgentRegistry }, { AgentLoop }, { LlmAdapter, LlmRuntime, createUserMessage },
    { SessionStore }, { SessionProjectionRegistry }, { PersistedSessionDataService },
    { SystemPrompt }, { ToolsService }, native,
  ] = await Promise.all([
    'cordis', 'dsh-agent', 'dsh-agent-loop', 'dsh-llm', 'dsh-session-store',
    'dsh-session-projection', 'dsh-session-data-persisted', 'dsh-system-prompt', 'dsh-tools',
    'dsh-tool-registry-native',
  ].map(runtimeLoad))

  const root = join(base, 'library')
  const backend = createBackend({ root, home: join(base, 'dsh-home') })
  const paths = await backend.raw(['memory', 'paths', '--json'])
  assert.equal(paths.ok, true, paths.reason ?? paths.stderr)
  assert.equal(paths.json?.root, root, '后端必须解析到隔离库')
  assert.equal(await realpath(root), root, '隔离库必须是规范绝对路径')

  const ctx = new Context()
  const handles = []
  const install = async (plugin, config = {}) => {
    const handle = ctx.plugin(plugin, config)
    handles.push(handle)
    await handle
  }
  const log = []
  let steps = []
  let issued = 0
  const parseToolResults = (messages) => messages
    .filter((message) => message.role === 'tool')
    .map((message) => {
      const raw = message.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n')
      try { return JSON.parse(raw) } catch { return { ok: false, __raw: raw } }
    })
  const adapter = new class extends LlmAdapter {
    async *stream(request) {
      // 同一轮里的下一步要能读到上一步真实的工具结果，所以从请求里的 tool 消息取。
      const seen = parseToolResults(request.messages)
      const step = steps.shift()
      const call = typeof step === 'function' ? step({ results: seen }) : undefined
      if (!call) {
        yield { type: 'text-delta', index: 0, text: '知道了。' }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      const args = call.args ?? {}
      yield { type: 'tool-call-delta', index: 0, id: `batch-${++issued}`,
        name: call.name ?? 'aurorix_batch', argumentsDelta: JSON.stringify(args) }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    }
  }()

  let active
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    try {
      await active?.dispose?.()
    } finally {
      for (const handle of handles.reverse()) await handle.dispose()
    }
  }
  try {
    for (const plugin of [SessionStore, PersistedSessionDataService, SessionProjectionRegistry, AgentRegistry, LlmRuntime]) {
      await install(plugin)
    }
    await install({ name: 'agb-batch-runtime-adapter', inject: ['llm'],
      apply(scope) { scope.llm.registerAdapter([PROVIDER], adapter) } })
    for (const plugin of [SystemPrompt, ToolsService, native, AgentLoop]) await install(plugin)
    await install((scope) => {
      attachHost(scope, { backend, config: {
        // 只要工具与授权链路；关掉提示词注入，测试不与快照重建纠缠。
        injectSnapshot: false, injectManual: false, toolEnabled: true,
        statePath: join(base, 'access.json'),
      } })
    })
    active = await ctx.agents.create({
      sessionId: label, meta: { cwd: base }, signal,
      agentOptions: { provider: PROVIDER, model: 'fixture' },
    })
  } catch (error) {
    await close()
    throw error
  }

  const session = () => active.agent.session

  /** 跑一轮：plan 是每步一个「返回 {name,args} 或 null」的函数；null 表示停止。 */
  async function turn(text, plan) {
    steps = [...(plan ?? [])]
    const before = session().seq
    active.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await active.agent.whenIdle()
    assert.equal(steps.length, 0, `这一轮的脚本没跑完：剩 ${steps.length} 步（${text}）`)
    // 与 intent.test.js 同一条读取口径：0.3 用 readEvents，0.2.2-rc.1 只有 snapshotEvents。
    const events = typeof session().readEvents === 'function'
      ? await session().readEvents(0, session().seq)
      : session().snapshotEvents(0, session().seq)
    const fresh = events.slice(before)
    const calls = fresh.filter((event) => event.type === 'tool/call').map((event) => event.data)
    const results = []
    for (const event of fresh.filter((row) => row.type === 'tool/result')) {
      const message = event.data.message
      assert.equal(message.role, 'tool', `tool/result 形状变了：${JSON.stringify(event.data)}`)
      assert.equal(message.source?.kind, 'tool', `tool/result.source 变了：${JSON.stringify(message.source)}`)
      assert.ok(calls.some((call) => call.callId === message.toolCallId), `tool/result 没有对应的 tool/call：${JSON.stringify(message)}`)
      const raw = message.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n')
      let parsed
      try { parsed = JSON.parse(raw) } catch { parsed = { ok: false, __raw: raw } }
      results.push({ parsed, raw, message, callId: message.toolCallId, event: event.data })
    }
    for (const call of calls) {
      log.push(`[${label}] 用户「${text}」→ tool/call ${call.name} ${call.arguments}`)
    }
    for (const row of results) {
      log.push(`[${label}] tool/result keys=${JSON.stringify(Object.keys(row.event).sort())} ` +
        `role=${row.message.role} source=${JSON.stringify(row.message.source)} ` +
        `toolCallId=${row.message.toolCallId} → ${row.raw}`)
    }
    const ends = fresh.filter((event) => event.type === 'turn/end')
    assert.equal(ends.length, 1, `每轮应有一个 turn/end：${JSON.stringify(fresh.map((row) => row.type))}`)
    assert.equal(ends[0].data.reason.kind, 'completed', `这一轮没正常结束：${JSON.stringify(ends[0].data.reason)}`)
    return { events: fresh, calls, results }
  }

  const write = async (plane, title, body) => {
    const written = await backend.write({ plane, title, body })
    assert.equal(written.ok, true, written.reason)
    return written.record.id
  }

  return { backend, close, log, root, turn, write }
}

async function withRuntime(t, name, run) {
  const iso = await isolate(t, name)
  let rt
  try {
    rt = await setup({ base: iso.base, signal: t.signal, label: `agb-batch-runtime-${name}` })
    await run(rt, iso)
  } catch (error) {
    for (const line of rt?.log ?? []) t.diagnostic(line)
    throw error
  } finally {
    try { await rt?.close() } finally { await iso.restore() }
  }
}

test('截图参数：read 夹带 set/to_plane 仍成功并回 ignored_fields', { skip }, async (t) => {
  await withRuntime(t, 'read', async (rt) => {
    const id = await rt.write('rules', '虚构硬规则', '这条只用于隔离测试。')
    const { results, calls } = await rt.turn('先看规则这条记忆写了什么', [
      // 与用户截图里的整串参数一致：read 还夹带了 update 的 set 和 move 的 to_plane。
      () => ({ args: {
        action: 'read', plane: 'rules', limit: 5, projection: 'ids', status: 'active',
        set: { title: '', content: '', read_when: '' },
        to_plane: 'rules',
      } }),
    ])
    assert.equal(calls.length, 1)
    assert.equal(calls[0].name, 'aurorix_batch')
    const [result] = results.map((row) => row.parsed)
    assert.equal(result.ok, true, `read 不该因无关字段失败：${results[0]?.raw}`)
    assert.equal(result.action, 'read')
    assert.equal(result.apply, false)
    assert.ok(!('plan' in result), `read 不该给 plan：${results[0]?.raw}`)
    assert.deepEqual(result.items.map((item) => item.id), [id])
    assert.ok(Array.isArray(result.ignored_fields), `结果要带 ignored_fields：${results[0]?.raw}`)
    assert.deepEqual([...result.ignored_fields].sort(), ['set', 'to_plane'], `忽略的字段要报出来：${results[0]?.raw}`)
    // 只读：记录没被改，修订号也没涨。
    const record = await rt.backend.read(id)
    assert.equal(record.ok, true, record.reason)
    assert.equal(record.record.status, 'active')
    assert.equal(Number(record.record.revision), 1)
    assert.equal(record.record.title, '虚构硬规则')
  })
})

test('明确授权：同轮预演 + 应用永久删除，plan 不能重放', { skip }, async (t) => {
  await withRuntime(t, 'authorized', async (rt) => {
    const id = await rt.write('rules', '待删虚构规则', '这条只用于隔离测试。')
    let applied
    const { results } = await rt.turn('我授权你删除这条记忆', [
      () => ({ args: { action: 'delete', ids: [id] } }),
      (state) => {
        applied = state.results.at(-1)?.plan
        return { args: { action: 'delete', apply: true, plan: applied } }
      },
      () => ({ args: { action: 'delete', apply: true, plan: applied } }),
    ])
    const [preview, appliedResult, replay] = results.map((row) => row.parsed)
    assert.equal(preview.ok, true, `预演应成功：${results[0]?.raw}`)
    assert.equal(preview.apply, false)
    assert.equal(typeof preview.plan, 'string', `预演要回一次性 plan：${results[0]?.raw}`)
    assert.equal(preview.items[0].result, 'planned')
    assert.equal(appliedResult.ok, true, `已明确授权，应用应成功：${results[1]?.raw}`)
    assert.equal(appliedResult.apply, true)
    assert.equal(appliedResult.changed, 1, `应用要真删一条：${results[1]?.raw}`)
    assert.equal(appliedResult.failed, 0)
    // 永久删除：后端按 ID 读不到这条记录，报 not_found。
    const gone = await rt.backend.read(id)
    assert.equal(gone.ok, false, `删除后不该还能读到：${JSON.stringify(gone).slice(0, 300)}`)
    assert.equal(gone.code, 'not_found', `删除后应按 not_found 报：${JSON.stringify(gone).slice(0, 300)}`)
    // 不软删：回收站里也不该留下这条。
    const trash = await rt.backend.raw(['memory', 'trash', '--json'])
    assert.equal(trash.ok, true, trash.reason)
    assert.equal(trash.json?.total, 0, `永久删除不该留墓碑：${JSON.stringify(trash.json).slice(0, 300)}`)
    // 同一 plan 不能重放。
    assert.equal(replay.ok, false, `plan 不能重放：${results[2]?.raw}`)
    assert.equal((await rt.backend.read(id)).ok, false)
  })
})

test('跨回合确认：预演后新消息“确认删除”用原 plan 永久删除，之后不能重放', { skip }, async (t) => {
  await withRuntime(t, 'confirm', async (rt) => {
    const id = await rt.write('rules', '准备删除的虚构规则', '这条只用于隔离测试。')
    const first = await rt.turn('删除这条记忆', [
      () => ({ args: { action: 'delete', ids: [id] } }),
    ])
    const preview = first.results[0].parsed
    // 下一轮要用的 plan 只能来自这一轮真实的 tool/result，不能提前预取。
    const previewed = preview.plan
    assert.equal(preview.ok, true, `预演应成功：${first.results[0].raw}`)
    assert.equal(typeof preview.plan, 'string', `预演要回一次性 plan：${first.results[0].raw}`)
    // 预演不写：此刻还是 active，修订号未变。
    const before = await rt.backend.read(id)
    assert.equal(before.ok, true)
    assert.equal(before.record.status, 'active')
    assert.equal(Number(before.record.revision), 1)
    assert.ok(!('apply' in preview) || preview.apply === false)

    // 先原样带上 plan 应用一次；若宿主改用别的 plan，下一轮的真实错误会写进诊断。
    const second = await rt.turn('确认删除', [
      () => ({ args: { action: 'delete', apply: true, plan: previewed } }),
    ])
    const [applied, replay] = second.results.map((row) => row.parsed)
    assert.equal(applied.ok, true, `紧接着确认应能删：${second.results[0].raw}`)
    assert.equal(applied.changed, 1, `确认后要真删：${second.results[0].raw}`)
    const gone = await rt.backend.read(id)
    assert.equal(gone.ok, false, `删除后不该还能读到：${JSON.stringify(gone).slice(0, 300)}`)
    assert.equal(gone.code, 'not_found')
    const trash = await rt.backend.raw(['memory', 'trash', '--json'])
    assert.equal(trash.ok, true, trash.reason)
    assert.equal(trash.json?.total, 0, `永久删除不该留墓碑：${JSON.stringify(trash.json).slice(0, 300)}`)

    // 再一轮“确认删除”都不能复活同一个 plan。
    const third = await rt.turn('确认删除', [
      () => ({ args: { action: 'delete', apply: true, plan: previewed } }),
    ])
    assert.equal(third.results[0].parsed.ok, false, `旧 plan 不能再用：${third.results[0].raw}`)
    assert.equal((await rt.backend.read(id)).ok, false)
  })
})

test('取消后再确认：不能删', { skip }, async (t) => {
  await withRuntime(t, 'cancel', async (rt) => {
    const id = await rt.write('rules', '取消后不该删的虚构规则', '这条只用于隔离测试。')
    const first = await rt.turn('删除这条记忆', [
      () => ({ args: { action: 'delete', ids: [id] } }),
    ])
    const previewed = first.results[0].parsed.plan
    assert.equal(typeof previewed, 'string', `先要有原 plan 才能验证取消：${first.results[0].raw}`)
    assert.equal(first.results[0].parsed.ok, true, `预演应成功：${first.results[0].raw}`)

    const cancelled = await rt.turn('取消', [
      () => ({ args: { action: 'delete', apply: true, plan: previewed } }),
    ])
    assert.equal(cancelled.results[0].parsed.ok, false, `取消后不该删：${cancelled.results[0].raw}`)
    assert.equal((await rt.backend.read(id)).record?.status, 'active')

    const later = await rt.turn('确认删除', [
      () => ({ args: { action: 'delete', apply: true, plan: previewed } }),
    ])
    assert.equal(later.results[0].parsed.ok, false, `取消后再说确认也不能删：${later.results[0].raw}`)
    const after = await rt.backend.read(id)
    assert.equal(after.ok, true, '记录必须还在')
    assert.equal(after.record.status, 'active')
    assert.equal(Number(after.record.revision), 1, '预演与应用都不能改修订号')
  })
})

test('中间夹无关消息后确认：不能删', { skip }, async (t) => {
  await withRuntime(t, 'unrelated', async (rt) => {
    const id = await rt.write('rules', '无关消息后不该删的虚构规则', '这条只用于隔离测试。')
    const first = await rt.turn('删除这条记忆', [
      () => ({ args: { action: 'delete', ids: [id] } }),
    ])
    const previewed = first.results[0].parsed.plan
    assert.equal(typeof previewed, 'string', `先要有原 plan 才能验证无关消息：${first.results[0].raw}`)
    assert.equal(first.results[0].parsed.ok, true, `预演应成功：${first.results[0].raw}`)

    await rt.turn('今天星期几', [])
    const later = await rt.turn('确认删除', [
      () => ({ args: { action: 'delete', apply: true, plan: previewed } }),
    ])
    assert.equal(later.results[0].parsed.ok, false, `中间有别的消息就不能确认：${later.results[0].raw}`)
    const after = await rt.backend.read(id)
    assert.equal(after.ok, true, '记录必须还在')
    assert.equal(after.record.status, 'active')
    assert.equal(Number(after.record.revision), 1)
  })
})
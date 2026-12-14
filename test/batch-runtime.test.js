// 真实宿主入口：AgentLoop → ToolsService(native) → attachHost 注册的 aurorix_batch。
// 模型由本地脚本 adapter 顶替，库是临时目录里的真实内置后端；不读个人库、不改 profile。
//
// 覆盖用户实际遇到的几件事：
//   1) 只读调用夹带 set:{title,content,read_when} 与 to_plane（截图里模型多写的参数）
//      不能失败，结果要回 ignored_fields；
//   2) 截图里的 {action:delete, plane, offset, limit, projection} 没带 apply 就只是预览，
//      即使用户下一句只回「要」，再发一次同样的调用也还是预览，不会偷偷删除；
//   3) 直接 {action:delete, ids|plane, apply:true} 没有既有预览也能删，多余参数被过滤；
//   4) 显式目标优先于随行的旧 plan；只带 plan 仍兼容且只能用一次；
//   5) 删除后记录、库内附件都消失，不产生新备份/墓碑，原附件、邻居、其他平面不动。
//
// 默认用仓库源码；要交叉验证已安装的版本：
//   AGB_PACKAGE_DIR=/root/.dsh/profiles/web/node_modules/dsh-aurorix-agentbook \
//     node --test test/batch-runtime.test.js
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { access, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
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
  const attach = async (id, file) => {
    const r = await backend.raw(['attach', 'add', id, file])
    assert.equal(r.ok, true, r.stderr || r.reason)
  }

  return { backend, close, log, root, turn, write, attach }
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

const gone = path => assert.rejects(access(path), { code: 'ENOENT' })
const exists = async path => access(path).then(() => true, () => false)
// 删除后记录目录和墓碑目录里不能出现任何以该 ID 命名的残留。
async function assertNoResidue(dirs, id) {
  for (const parent of dirs) {
    let names
    try { names = await readdir(parent) } catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    const leftovers = names.filter(name => name === id || name.startsWith(`${id}-`) || name.startsWith(`${id}.`))
    assert.deepEqual(leftovers, [], `${parent} 里还有残留：${leftovers.join(', ')}`)
  }
}
const recordsDir = (rt, plane) => join(rt.root, 'planes', plane, 'records')
const tombDir = rt => join(rt.root, 'planes', 'tombstones', 'records')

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

test('截图删除预览无 apply 保持预览；用户回「要」再预览也不删', { skip }, async (t) => {
  await withRuntime(t, 'preview', async (rt, iso) => {
    const id = await rt.write('rules', '待删虚构规则', '这条只用于隔离测试。')
    const source = join(iso.base, 'source.txt')
    await writeFile(source, 'attachment-source')
    await rt.attach(id, source)
    const dir = recordsDir(rt, 'rules')
    const refs = join(dir, `${id}-refs`, 'source.txt')
    const before = await rt.backend.read(id)
    assert.equal(await exists(refs), true, '预演前附件副本应存在')

    // 截图里的调用：带 plane/offset/limit/projection，但没带 apply。
    const previewArgs = { action: 'delete', plane: 'rules', offset: 0, limit: 8, projection: 'content' }
    const first = await rt.turn('删掉规则里这条记忆', [() => ({ args: previewArgs })])
    const preview = first.results[0].parsed
    assert.equal(first.calls.length, 1)
    assert.equal(preview.ok, true, first.results[0].raw)
    assert.equal(preview.apply, false, `没带 apply 必须只是预览：${first.results[0].raw}`)
    assert.equal(preview.changed, 0)
    assert.equal(preview.items[0].id, id)
    assert.equal(preview.items[0].result, 'planned')
    assert.ok(preview.ignored_fields.includes('projection'), `delete 不该用 projection：${first.results[0].raw}`)
    // 预览不写：记录、修订号、附件副本都还在。
    const afterPreview = await rt.backend.read(id)
    assert.equal(afterPreview.ok, true)
    assert.equal(afterPreview.record.status, 'active')
    assert.equal(Number(afterPreview.record.revision), Number(before.record.revision))
    assert.equal(await exists(refs), true)
    assert.equal(await readFile(refs, 'utf8'), 'attachment-source')

    // 下一句用户只回「要」：模型若再发同样的无 apply 预览，也必须还是预览，不能偷删。
    const second = await rt.turn('要', [() => ({ args: previewArgs })])
    const again = second.results[0].parsed
    assert.equal(again.ok, true, second.results[0].raw)
    assert.equal(again.apply, false, `用户说「要」但调用没带 apply，仍只是预览：${second.results[0].raw}`)
    assert.equal(again.changed, 0)
    const still = await rt.backend.read(id)
    assert.equal(still.ok, true, '预览不能被「要」触发成删除')
    assert.equal(still.record.status, 'active')
    assert.equal(Number(still.record.revision), Number(before.record.revision))
    assert.equal(await exists(refs), true)
    assert.equal(await exists(join(dir, `${id}.json`)), true)
    assert.equal((await rt.backend.raw(['memory', 'trash', '--json'])).json.total, 0, '不该生成墓碑')
  })
})

test('直连 apply 删 ids 无预览：记录与附件消失，不生成备份或墓碑，原件和别的平面不动', { skip }, async (t) => {
  await withRuntime(t, 'direct-ids', async (rt, iso) => {
    const id = await rt.write('rules', '直连删除的规则', '这条只用于隔离测试。')
    const neighbour = await rt.write('rules', '同层邻居', '不能被顺带删掉。')
    const other = await rt.write('profile', '另一平面', '也不能动。')
    const source = join(iso.base, 'source.txt')
    await writeFile(source, 'original-source')
    await rt.attach(id, source)
    await rt.attach(neighbour, source)
    await rt.attach(other, source)
    const dir = recordsDir(rt, 'rules')
    const profileDir = recordsDir(rt, 'profile')
    const refs = join(dir, `${id}-refs`, 'source.txt')

    // 没有任何既有预览、也没有 plan：直接按 ids 删除。
    const { results, calls } = await rt.turn('删掉这条记忆', [
      () => ({ args: { action: 'delete', apply: true, ids: [id] } }),
    ])
    assert.equal(calls.length, 1)
    const result = results[0].parsed
    assert.equal(result.ok, true, results[0].raw)
    assert.equal(result.apply, true, results[0].raw)
    assert.equal(result.changed, 1, results[0].raw)
    assert.equal(result.failed, 0)
    assert.equal(result.items[0].id, id)
    assert.equal(result.items[0].result, 'applied')
    assert.equal(result.items[0].permanent, true)
    assert.equal(result.items[0].attachments, 1)

    // 记录文件和附件副本都真没了，墓碑目录也不留痕。
    assert.equal((await rt.backend.read(id)).code, 'not_found')
    await gone(join(dir, `${id}.json`))
    await gone(join(dir, `${id}-refs`))
    await gone(refs)
    await assertNoResidue([dir, tombDir(rt)], id)
    assert.equal((await rt.backend.raw(['memory', 'trash', '--json'])).json.total, 0, '永久删除不该生成墓碑')
    // 删除过程中不留下库锁或临时别名文件。
    const leftovers = (await readdir(iso.base)).filter(name => name.endsWith('.lock') || name.includes('.aliases-'))
    assert.deepEqual(leftovers, [], `删除后残留了锁或临时文件：${leftovers.join(', ')}`)

    // 原件、同层邻居及其附件、另一平面及其附件都原样。
    assert.equal(await readFile(source, 'utf8'), 'original-source')
    const keptNeighbour = await rt.backend.read(neighbour)
    assert.equal(keptNeighbour.record.status, 'active')
    assert.equal(await readFile(join(dir, `${neighbour}-refs`, 'source.txt'), 'utf8'), 'original-source')
    const keptOther = await rt.backend.read(other)
    assert.equal(keptOther.record.status, 'active')
    assert.equal(keptOther.record.plane, 'profile')
    assert.equal(await readFile(join(profileDir, `${other}-refs`, 'source.txt'), 'utf8'), 'original-source')
    assert.equal(await exists(join(dir, `${neighbour}.json`)), true)
  })
})

test('直连 apply 按 plane 整层删除并过滤多余参数，只删目标层', { skip }, async (t) => {
  await withRuntime(t, 'direct-plane', async (rt, iso) => {
    const a = await rt.write('rules', '规则甲', '甲')
    const b = await rt.write('rules', '规则乙', '乙')
    const keep = await rt.write('profile', '用户画像', '别动')
    const source = join(iso.base, 'source.txt')
    await writeFile(source, 'plane-source')
    await rt.attach(a, source)
    await rt.attach(keep, source)

    const noise = {
      set: { title: '不该被写', content: '不该被写', read_when: '' },
      changes: [{ id: keep, set: { title: '不该被改' } }],
      to_plane: 'profile',
      status: 'deleted',
      projection: 'content',
    }
    const { results } = await rt.turn('删掉规则这一层', [
      () => ({ args: { action: 'delete', apply: true, plane: 'rules', limit: 8, ...noise } }),
    ])
    const result = results[0].parsed
    assert.equal(result.ok, true, results[0].raw)
    assert.equal(result.apply, true, results[0].raw)
    assert.equal(result.changed, 2, results[0].raw)
    assert.equal(result.failed, 0)
    // 只报被忽略的字段名，不回传被丢弃的正文。
    for (const key of ['set', 'changes', 'to_plane', 'status', 'projection']) {
      assert.ok(result.ignored_fields.includes(key), `应报 ignored_fields 含 ${key}：${results[0].raw}`)
    }
    assert.equal(JSON.stringify(result).includes('不该被写'), false, '被丢弃的值不能回显')
    assert.equal(JSON.stringify(result).includes('不该被改'), false)

    for (const id of [a, b]) {
      assert.equal((await rt.backend.read(id)).code, 'not_found')
      await assertNoResidue([recordsDir(rt, 'rules'), tombDir(rt)], id)
    }
    await gone(join(recordsDir(rt, 'rules'), `${a}-refs`))
    // 另一平面与它的附件原样。
    const profile = await rt.backend.read(keep)
    assert.equal(profile.ok, true)
    assert.equal(profile.record.status, 'active')
    assert.equal(profile.record.title, '用户画像')
    assert.equal(profile.record.content, '别动')
    assert.equal(await readFile(join(recordsDir(rt, 'profile'), `${keep}-refs`, 'source.txt'), 'utf8'), 'plane-source')
    assert.equal(await readFile(source, 'utf8'), 'plane-source')
    assert.equal((await rt.backend.raw(['memory', 'trash', '--json'])).json.total, 0)
  })
})

test('显式目标优先于随行旧 plan，只删目标不按 plan 删别的', { skip }, async (t) => {
  await withRuntime(t, 'precedence', async (rt) => {
    const a = await rt.write('rules', '甲', '甲')
    const b = await rt.write('rules', '乙', '乙')
    const preview = await rt.turn('先看看要删哪些', [
      () => ({ args: { action: 'delete', ids: [a, b] } }),
    ])
    const plan = preview.results[0].parsed.plan
    assert.equal(typeof plan, 'string', `预演要回 plan：${preview.results[0].raw}`)

    // 显式目标只有 a，同时带上覆盖 [a,b] 的旧 plan：必须只删 a，plan 记进 ignored_fields。
    const applied = await rt.turn('只要删甲这条', [
      () => ({ args: { action: 'delete', apply: true, ids: [a], plan } }),
    ])
    const result = applied.results[0].parsed
    assert.equal(result.ok, true, applied.results[0].raw)
    assert.equal(result.changed, 1, applied.results[0].raw)
    assert.ok(result.ignored_fields.includes('plan'), `显式目标优先时 plan 应被忽略：${applied.results[0].raw}`)
    assert.equal((await rt.backend.read(a)).code, 'not_found')
    assert.equal((await rt.backend.read(b)).record.status, 'active')
  })
})

test('只带 plan 的旧调用仍兼容且只能使用一次', { skip }, async (t) => {
  await withRuntime(t, 'plan-once', async (rt) => {
    const id = await rt.write('rules', '计划删除', '只用于隔离测试。')
    const preview = await rt.turn('删除这条记忆', [
      () => ({ args: { action: 'delete', ids: [id] } }),
    ])
    const plan = preview.results[0].parsed.plan
    assert.equal(typeof plan, 'string', `预演要回 plan：${preview.results[0].raw}`)
    assert.equal((await rt.backend.read(id)).record.status, 'active', '预演不写')

    const applied = await rt.turn('好', [
      () => ({ args: { action: 'delete', apply: true, plan } }),
    ])
    const done = applied.results[0].parsed
    assert.equal(done.ok, true, applied.results[0].raw)
    assert.equal(done.changed, 1, applied.results[0].raw)
    assert.equal((await rt.backend.read(id)).code, 'not_found')

    // 同一 plan 不能重放：已经消费，且已无目标。
    const replay = await rt.turn('再删一次', [
      () => ({ args: { action: 'delete', apply: true, plan } }),
    ])
    const again = replay.results[0].parsed
    assert.equal(again.ok, false, `旧 plan 不能再用：${replay.results[0].raw}`)
    assert.match(String(again.reason), /plan/, replay.results[0].raw)
    assert.equal((await rt.backend.read(id)).code, 'not_found')
  })
})

import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createBackend, PLANES } from '../lib/abook.js'
import { installedPath } from '../lib/backend.js'
import { BATCH_PARAMETERS, batchAction, runBatch } from '../lib/batch.js'

// CLI 的 --root、环境变量和 HOME 兜底全部隔离。先验证实际路径再造任何数据。
const temp = realpathSync(tmpdir())
const home = mkdtempSync(join(temp, 'agb-batch-test-'))
const dsh = join(home, '.dsh')
const root = join(home, 'fictional-book')
const previous = { HOME: process.env.HOME, ABOOK_ROOT: process.env.ABOOK_ROOT, DSH_HOME: process.env.DSH_HOME, ABOOK_BIN: process.env.ABOOK_BIN }
process.env.HOME = home
process.env.ABOOK_ROOT = root
process.env.DSH_HOME = dsh
delete process.env.ABOOK_BIN
after(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  assert.equal(realpathSync(home), home)
  assert.equal(dirname(home), temp)
  assert.match(basename(home), /^agb-batch-test-[\w-]{6}$/)
  rmSync(home, { recursive: true })
})
const backend = createBackend({ root, home: dsh })
assert.equal(backend.root, root)
assert.equal(backend.home, dsh)
const paths = await backend.raw(['memory', 'paths', '--json'])
assert.equal(paths.ok, true, paths.stderr)
assert.equal(paths.json.root, root)
assert.equal(realpathSync(root), root)
assert.equal(paths.json.marker.exists, true)
assert.equal(backend.bin, installedPath(dsh))

async function seed(plane, title, body = `虚构正文 ${title}`, readWhen = '') {
  const w = await backend.write({ plane, title, body, readWhen })
  assert.ok(w.ok, w.reason)
  return w.record.id
}
async function read(id) {
  const found = await backend.read(id)
  assert.ok(found.ok, found.reason)
  return found.record
}
const batch = (args, session = 'batch-test') => runBatch(backend, args, session)
// 只有 plan 的直执行：等同宿主用预演那一页再执行一次。
const apply = ({ action, plan }, session) => batch({ action, apply: true, plan }, session)

test('动作和范围严格：没有全库默认值、命令透传、明文保险箱或任意路径', async () => {
  const actions = ['read', 'update', 'move', 'delete']
  assert.deepEqual(BATCH_PARAMETERS.properties.action.enum, actions)
  assert.deepEqual(BATCH_PARAMETERS.properties.plane.enum, PLANES)
  assert.deepEqual(BATCH_PARAMETERS.properties.to_plane.enum, PLANES)
  let calls = 0
  const guarded = { async raw() { calls++ } }
  for (const action of actions) {
    assert.equal(batchAction({ action }), action)
    assert.equal(batchAction({ action, apply: true }), action)
    await assert.rejects(runBatch(guarded, { action }))
    // 直执行不需要 plan、会话或授权；缺目标时报的是缺目标。
    if (action !== 'read') await assert.rejects(runBatch(guarded, { action, apply: true }, 'batch-test'), /目标/)
  }
  for (const action of ['vault', 'delete-all', 'write', 'txn', 'purge', 'restore', 'toString', '__proto__', undefined]) {
    assert.throws(() => batchAction({ action }))
    await assert.rejects(runBatch(guarded, { action, plane: 'rules' }))
  }
  for (const plane of ['all', 'credentials', 'vault', 'tombstones', '../profile', '--root=other', '']) {
    await assert.rejects(runBatch(guarded, { action: 'read', plane }))
    await assert.rejects(runBatch(guarded, { action: 'move', to_plane: plane, ids: ['M-2'] }))
  }
  for (const args of [
    { ids: [] }, { ids: ['one', 'one'] }, { ids: ['../two'] }, { ids: ['123'] }, { ids: ['x', null], limit: 1 },
    { ids: ['--root=other'] }, { ids: ['a'.repeat(161)] }, { action: 'read', ids: ['id'], status: 'missing' },
    { limit: 21 }, { limit: 0 }, { offset: -1 }, { offset: 1.5 }, { offset: '1' }, { apply: 'true' },
    { action: 'read', projection: 'raw' },
    // 更新类参数在直执行时同样要校验，不能因为写了 apply:true 就跳过。
    { action: 'update', apply: true, ids: ['X'], set: { title: '', content: '', read_when: '' } },
    { action: 'update', apply: true, ids: ['X'], set: { content: ' ' } },
    { action: 'update', apply: true, ids: ['X'], set: { title: '坏\n标题' } },
    { action: 'update', apply: true, changes: [{ id: 'X', revision: 0, set: { title: 't' } }] },
    { action: 'update', apply: true, ids: ['X'], changes: [{ id: 'Y', set: { title: 't' } }] },
    { action: 'update', apply: true, ids: ['X'], set: { read_when: `dshgo-message-v1-${'a'.repeat(32)}` } },
  ]) await assert.rejects(runBatch(guarded, { action: 'delete', plane: 'rules', ...args }, 'batch-test'))
  // 不存在的 plan 不能当目标；带显式目标时按目标走，plan 只记名不阻塞。
  await assert.rejects(runBatch(guarded, { action: 'delete', apply: true, plan: 'token' }, 'batch-test'), /plan/)
  await assert.rejects(runBatch(guarded, { action: 'delete', plan: 'token' }, 'batch-test'), /plan/)
  assert.equal(calls, 0)
})

test('真实批读：按层和 ID 分页、投影、长文截断、逐条返回找不到或越层', async () => {
  const long = '大🌿\n'.repeat(9000)
  const ids = [await seed('soul', '甲', long), await seed('soul', '乙'), await seed('soul', '丙')]
  const first = await batch({ action: 'read', plane: 'soul', limit: 2, projection: 'ids' })
  assert.equal(first.total, 3)
  assert.equal(first.next_offset, 2)
  assert(!first.plan && !first.apply && !first.changed)
  assert.deepEqual(Object.keys(first.items[0]).sort(), ['id', 'plane', 'revision', 'status'])
  const last = await batch({ action: 'read', plane: 'soul', offset: first.next_offset, limit: 2 })
  assert.deepEqual([...first.items, ...last.items].map(row => row.id), ids.slice().sort())
  assert.equal(last.next_offset, null)
  assert.equal(last.items[0].revision, 1)
  assert.ok(last.items[0].preview)
  assert.ok(!('content' in last.items[0]))
  const all = await batch({ action: 'read', ids, projection: 'content' })
  assert.equal(all.items[1].content, '虚构正文 乙')
  assert.ok(long.startsWith(all.items[0].content))
  assert.ok(all.items[0].content.isWellFormed())
  assert.deepEqual(all.items[0].truncated, ['content'])
  assert.ok(Buffer.byteLength(JSON.stringify(all)) < 16_000)
  const partial = await batch({ action: 'read', ids: [ids[1], 'missing-id', ids[2]], limit: 2 })
  assert.equal(partial.ok, false)
  assert.equal(partial.failed, 1)
  assert.equal(partial.next_offset, 2)
  assert.equal(partial.items[0].id, ids[1])
  assert.equal(partial.items[1].result, 'failed')
  const wrongPlane = await batch({ action: 'delete', plane: 'rules', ids: [ids[1]] })
  assert.equal(wrongPlane.ok, false)
  assert.equal(wrongPlane.plan, undefined)
  assert.equal((await read(ids[1])).status, 'active')
})

test('真实逐条更新：预演零写；plan 只作数据关联，显式目标优先，重放被拒', async () => {
  const source = `dshgo-message-v1-${'a'.repeat(32)}`
  const a = await seed('explicit', '旧标题', '虚构段落', `${source}\n原读时机`)
  const b = await seed('explicit', '乙')
  const body = '虚构内容\n--root=not-a-flag\n🍃'
  const args = { action: 'update', changes: [
    { id: a, revision: 1, set: { title: '--root=not-a-flag', content: body, read_when: '新读时机' } },
    { id: b, set: { title: '乙的新标题' } },
  ] }
  const preview = await batch(args, 's1')
  assert.ok(preview.ok && !preview.apply && !preview.changed)
  assert.match(preview.plan, /^[\w-]{22}$/)
  assert.deepEqual(preview.items[0].fields, ['title', 'content', 'read_when'])
  assert.doesNotMatch(JSON.stringify(preview), /虚构内容/)
  assert.equal((await read(a)).title, '旧标题')
  args.changes[0].set.title = '篡改后的数据'
  const input = { action: 'update', apply: true, plan: preview.plan }
  // 动作、会话或后端对不上时 plan 失效；此时又没有目标，只能报错，不能猜着写。
  await assert.rejects(batch({ ...input, action: 'delete' }, 's1'), /plan/)
  await assert.rejects(batch(input, 's2'), /plan/)
  await assert.rejects(runBatch(createBackend({ root, home: dsh }), input, 's1'), /plan/)
  assert.equal((await read(a)).revision, 1)
  // 显式目标优先：plan 只记进 ignored_fields，不阻塞，也不悄悄换掉本次目标。
  const applying = batch({ ...input, ids: [b], set: { content: '替换' } }, 's1')
  const result = await applying
  assert.ok(result.ok && result.apply, JSON.stringify(result))
  assert.deepEqual(result.ignored_fields, ['plan'])
  assert.equal(result.items[0].id, b)
  assert.doesNotMatch(JSON.stringify(result), /替换/)
  assert.equal(result.changed, 1)
  const untouched = await read(a)
  // a 一点没动，说明没有被 plan 覆盖掉。
  assert.deepEqual([untouched.title, untouched.content, untouched.read_when, untouched.revision], ['旧标题', '虚构段落', `${source}\n原读时机`, 1])
  assert.equal((await read(b)).content, '替换')
  // 同动作、同会话、同后端且不给目标时，才按 plan 那一页执行。
  const planned = await batch(input, 's1')
  assert.equal(planned.changed, 1, JSON.stringify(planned))
  assert.equal(planned.items.find(row => row.id === a).result, 'applied')
  // b 在显式目标那一步已经改过一次，plan 里没有它的 revision，所以按当时修订号冲突，不覆盖。
  assert.equal(planned.items.find(row => row.id === b).result, 'conflict')
  assert.equal((await read(a)).title, '--root=not-a-flag')
  assert.equal((await read(a)).content, body)
  assert.equal((await read(a)).read_when, `${source}\n新读时机`)
  assert.equal((await read(a)).revision, 2)
  assert.equal((await read(b)).title, '乙')
  assert.equal((await read(b)).revision, 2)
  // 同一 plan 不能重放，也不会退回成预演。
  await assert.rejects(batch(input, 's1'), /plan/)
  const stale = await batch(args)
  assert.equal(stale.ok, false)
  assert.equal(stale.plan, undefined)
  assert.match(stale.items[0].reason, /revision/)
  const unchanged = await batch({ action: 'update', ids: [b], set: { title: '乙' } })
  assert.equal(unchanged.items[0].result, 'unchanged')
  assert.ok(!unchanged.plan)
})

test('真实按层批改：预演后并发修改产生冲突，其他项明确报告，不扩大到新增记录', async () => {
  const a = await seed('rules', '虚构规则 1')
  const b = await seed('rules', '虚构规则 2')
  const preview = await batch({ action: 'update', plane: 'rules', set: { read_when: '批量核对时' } })
  const other = await seed('rules', '预演后新增')
  const write = await backend.update({ id: a, title: '独立更新', revision: 1 })
  assert.ok(write.ok)
  const result = await apply(preview)
  assert.equal(result.ok, false)
  assert.equal(result.failed, 1)
  assert.equal(result.changed, 1)
  assert.equal(result.items.find(row => row.id === a).result, 'conflict')
  assert.equal(result.items.find(row => row.id === b).result, 'applied')
  assert.equal((await read(a)).title, '独立更新')
  assert.equal((await read(a)).read_when, '')
  assert.equal((await read(b)).read_when, '批量核对时')
  assert.equal((await read(other)).read_when, '')
  await assert.rejects(apply(preview), /plan/)
})

async function legacyTrash(id) {
  const { revision } = await read(id)
  assert.ok((await backend.raw(['memory', 'delete', `--id=${id}`, `--expect-revision=${revision}`, '--json'])).ok)
}

test('真实跨层与旧回收站：来源收缩后续页不跳项、不触碰别层，软删条目只读', async () => {
  const a = await seed('long_term', '虚构甲')
  const b = await seed('long_term', '虚构乙')
  const c = await seed('profile', '不在目标层')
  const move = { action: 'move', plane: 'long_term', to_plane: 'episodic', limit: 1 }
  const first = await batch(move)
  assert.equal(first.next_offset, 1)
  assert.equal((await read(first.items[0].id)).plane, 'long_term')
  const moved = await apply(first)
  assert.equal(moved.changed, 1)
  assert.equal(moved.items[0].from_plane, 'long_term')
  assert.equal(moved.next_offset, 0)
  const last = await apply(await batch({ ...move, offset: moved.next_offset }))
  assert.equal(last.next_offset, null)
  assert.equal((await read(a)).plane, 'episodic')
  assert.equal((await read(b)).revision, 2)
  // 旧版写入的回收站条目仍可读，不能再用新版删除操作制作这种样本。
  for (const id of [a, c, b]) await legacyTrash(id)
  assert.equal((await read(a)).status, 'deleted')
  assert.equal((await batch({ action: 'read', plane: 'episodic' })).total, 0)
  const trash = await batch({ action: 'read', plane: 'episodic', status: 'deleted', projection: 'content', limit: 1, offset: 1 })
  assert.equal(trash.total, 2)
  assert.equal(trash.items.length, 1)
  assert.equal(trash.items[0].plane, 'episodic')
  assert.match(trash.items[0].content, /^虚构正文/)
  // 历史软删数据只能查阅：批量层不再提供恢复动作，也不会顺手把它们写回去。
  const snapshot = [await read(a), await read(b), await read(c)]
  for (const args of [{ action: 'restore', plane: 'episodic' }, { action: 'restore', ids: [a], apply: true }]) {
    await assert.rejects(batch(args), /read、update、move 或 delete/)
  }
  assert.deepEqual([await read(a), await read(b), await read(c)], snapshot, '旧软删条目不能被恢复或改写')
})

test('过期计划拒写，注入后端回执丢失时报告未知且不重试、不继续写', async t => {
  const ids = [await seed('profile', '虚构丁'), await seed('profile', '虚构戊')]
  const preview = await batch({ action: 'delete', ids })
  const clock = t.mock.method(Date, 'now', () => Date.parse(preview.expires_at))
  await assert.rejects(apply(preview), /plan/)
  clock.mock.restore()
  assert.equal((await read(ids[0])).status, 'active')
  let writes = 0
  const failing = {
    root,
    raw: backend.raw,
    async deleteMemory(options) {
      assert.equal((await backend.deleteMemory(options)).ok, true)
      writes++
      return { ok: false, code: 'timeout', stderr: '写后丢失回执' }
    },
  }
  const plan = await runBatch(failing, { action: 'delete', ids }, 'batch-test')
  const result = await runBatch(failing, { action: 'delete', plan: plan.plan, apply: true }, 'batch-test')
  assert.equal(result.ok, false)
  assert.equal(result.changed, 0)
  assert.equal(result.failed, 2)
  assert.deepEqual(result.items.map(row => row.result), ['unknown', 'not_attempted'])
  assert.equal(writes, 1)
  assert.equal((await backend.read(ids[0])).code, 'not_found')
  assert.equal((await read(ids[1])).status, 'active')
})

test('截图读列表夹带其他动作参数：只报名称，不泄露值、不写、不影响后面的应用', async () => {
  const id = await seed('rules', '只读样本')
  const clean = { action: 'read', plane: 'rules', projection: 'ids', status: 'active' }
  const before = await batch(clean)
  const set = Object.freeze({ content: '', read_when: '', title: '' })
  const args = Object.freeze({ ...clean, set, to_plane: 'rules' })
  assert.deepEqual(await batch(args), { ...before, ignored_fields: ['set', 'to_plane'] })
  const proposed = await batch({ action: 'delete', ids: [id] })
  const noise = { apply: true, plan: proposed.plan, changes: [{ id, revision: 0 }], ids: [], argv: ['vault'], root: home, hard: true, other: '不回显' }
  const result = await batch({ ...args, ...noise })
  assert.deepEqual(result, { ...before, ignored_fields: ['set', 'to_plane', ...Object.keys(noise).filter(k => k !== 'ids'), 'ids'] })
  assert.equal((await read(id)).status, 'active')
  assert.equal((await apply(proposed)).changed, 1)
  await assert.rejects(batch({ action: 'read', ...noise }), /请选择/)
  await assert.rejects(batch({ action: 'delete', hard: true, argv: ['vault'], root: home }), /不能默认/)
})

test('无关字段按动作投影只记名；plan 与显式目标同给时目标优先且不阻塞', async () => {
  const id = await seed('rules', '预演测试', '保留正文', '保留条件')
  const other = await seed('rules', '不改这条')
  const removed = await seed('rules', '只删除这条')
  const legacy = await seed('rules', '旧版可恢复')
  await legacyTrash(legacy)
  const snapshot = await read(id)
  const unused = '不会回显此值'
  const junk = { status: 'deleted', projection: 'content', plan: unused, extra: unused }
  const blank = { title: '', read_when: '', content: '' }
  // 1) 预演：只用当前动作的参数，无关字段只记名，绝不写。
  for (const [args, names] of [
    [{ action: 'update', ids: [id], set: { ...blank, title: '换标题', missing: unused }, changes: [] }, ['changes', 'set.content', 'set.read_when', 'set.missing']],
    [{ action: 'update', ids: [], set: blank, changes: [{ id, revision: 1, ignored: unused, set: { title: '单独标题', extra: unused } }] }, ['ids', 'set', 'changes[].ignored', 'changes[].set.extra']],
    [{ action: 'move', ids: [id], to_plane: 'long_term', set: blank, changes: [] }, ['set', 'changes']],
    [{ action: 'delete', ids: [removed], hard: true, set: blank, to_plane: 'rules' }, ['hard', 'set', 'to_plane']],
  ]) {
    const p = await batch({ ...args, ...junk })
    assert.ok(p.ok && p.plan && !p.changed, JSON.stringify(p))
    for (const key of [...Object.keys(junk), ...names]) assert.ok(p.ignored_fields.includes(key), key)
    assert.equal(JSON.stringify(p).includes(unused), false)
  }
  assert.deepEqual(await read(id), snapshot, '预演不写库')
  // 2) 显式目标 + 别人的旧 plan：目标优先，plan 只记名，不阻塞也不改目标。
  const proposed = await batch({ action: 'delete', ids: [removed] })
  const result = await batch({ action: 'delete', apply: true, plan: proposed.plan, ids: [other], hard: true, set: blank, to_plane: 'rules' })
  assert.ok(result.ok && result.apply, JSON.stringify(result))
  assert.equal(result.items[0].id, other)
  assert.ok(result.ignored_fields.includes('plan'))
  assert.equal(JSON.stringify(result).includes(unused), false)
  assert.equal((await backend.read(other)).code, 'not_found', '按显式目标执行')
  assert.equal((await read(removed)).status, 'active', '没被 plan 换掉目标')
  // 3) 只带 plan 执行仍按预演那一页走；plan 是可选关联，不是执行条件。
  const planned = await batch({ action: 'delete', apply: true, plan: proposed.plan })
  assert.equal(planned.changed, 1, JSON.stringify(planned))
  assert.equal((await backend.read(removed)).code, 'not_found')
  // 4) 同一 plan 不能重放，也不会退回预演。
  await assert.rejects(batch({ action: 'delete', apply: true, plan: proposed.plan }), /plan/)
  // 5) set、to_plane 单独出现时不是可用目标：不能让旧 plan 顶替它悄悄执行。
  const titlePlan = await batch({ action: 'update', ids: [id], set: { title: 'PREVIEW-T' } })
  assert.ok(titlePlan.plan, JSON.stringify(titlePlan))
  await assert.rejects(batch({ action: 'update', set: { title: 'NEW-T' }, apply: true, plan: titlePlan.plan }), /ids、changes 或 plane/)
  assert.equal((await read(id)).title, '预演测试', '被拒时不执行 plan，也不改标题')
  const movePlan = await batch({ action: 'move', ids: [id], to_plane: 'long_term' })
  assert.ok(movePlan.plan, JSON.stringify(movePlan))
  await assert.rejects(batch({ action: 'move', to_plane: 'profile', apply: true, plan: movePlan.plan }), /ids、changes 或 plane/)
  assert.equal((await read(id)).plane, 'rules', '被拒时不搬层')
  // 6) 带 plan 也不能绕过 to_plane 的枚举校验。
  await assert.rejects(batch({ action: 'move', ids: [id], to_plane: 'not-a-plane', apply: true }), /to_plane/)
  assert.equal((await read(legacy)).status, 'deleted', '旧软删条目不受这些操作影响')
})

test('直执行：无预演、无会话也能一步删除、更新、移动；apply:false 与取消不写', async () => {
  const a = await seed('episodic', '直删甲')
  const b = await seed('episodic', '直删乙')
  // 真实场景：{action:'delete', plane:'episodic', apply:true} 一次调用即永久删除。
  const direct = await runBatch(backend, { action: 'delete', plane: 'episodic', apply: true })
  assert.ok(direct.ok && direct.apply, JSON.stringify(direct))
  assert.equal(direct.changed, 2)
  assert.equal((await backend.read(a)).code, 'not_found')
  assert.equal((await backend.read(b)).code, 'not_found')
  const u = await seed('rules', '改前', '正文一', '条件一')
  const up = await runBatch(backend, { action: 'update', ids: [u], set: { title: '改后' }, apply: true })
  assert.equal(up.changed, 1)
  assert.equal((await read(u)).title, '改后')
  const mv = await runBatch(backend, { action: 'move', ids: [u], to_plane: 'long_term', apply: true })
  assert.equal(mv.changed, 1)
  assert.equal((await read(u)).plane, 'long_term')
  // apply:false 与省略 apply 都只读预演：别的会话只看截图时不能写库。
  for (const args of [{ action: 'delete', ids: [u], apply: false }, { action: 'delete', plane: 'long_term' }]) {
    const p = await runBatch(backend, args)
    assert.ok(!p.apply && p.changed === 0 && p.plan, JSON.stringify(p))
    assert.equal((await read(u)).status, 'active')
  }
  // 已取消的 signal：不写入，逐条报告未尝试。
  const controller = new AbortController()
  controller.abort()
  const cancelled = await runBatch(backend, { action: 'delete', ids: [u], apply: true }, undefined, { signal: controller.signal })
  assert.equal(cancelled.changed, 0)
  assert.deepEqual(cancelled.items.map(row => row.result), ['not_attempted'])
  assert.equal((await read(u)).status, 'active')
})

test('兼容物理和逻辑两种已删列表契约：原层旧数据 + 另一层墓碑 + 跨页重复', async () => {
  const row = (id, plane = 'rules') => ({ id, plane, status: 'deleted', revision: '3', title: '虚构 ' + id })
  const legacy = row('legacy')
  const moved = Array.from({ length: 201 }, (_, i) => row(`moved-${i}`))
  for (const logical of [false, true]) {
    const adapter = { async raw(argv) {
      assert.deepEqual(argv.slice(0, 2), ['memory', 'list'])
      assert.ok(argv.includes('--status=deleted'))
      assert.ok(!argv.includes('--full'))
      const get = key => argv.find(x => x.startsWith(`--${key}=`)).split('=')[1]
      const dir = get('plane')
      assert.ok(['rules', 'tombstones'].includes(dir))
      const rows = dir === 'tombstones' ? [row('other', 'profile'), ...moved] : logical ? [legacy, ...moved] : [legacy]
      const offset = Number(get('offset'))
      const limit = Number(get('limit'))
      return { ok: true, json: { total: rows.length, items: rows.slice(offset, offset + limit), offset, limit } }
    } }
    const page = await runBatch(adapter, { action: 'read', status: 'deleted', plane: 'rules', offset: 200 })
    assert.equal(page.total, 202)
    assert.deepEqual(page.items.map(row => row.id), ['moved-199', 'moved-200'])
    // 旧回收站只读：既不能整层恢复，也不能按 ID 恢复。
    await assert.rejects(runBatch(adapter, { action: 'restore', plane: 'rules', limit: 1 }, 'batch-test'), /read、update、move 或 delete/)
    await assert.rejects(runBatch(adapter, { action: 'restore', ids: ['legacy'], apply: true }, 'batch-test'), /read、update、move 或 delete/)
  }
})

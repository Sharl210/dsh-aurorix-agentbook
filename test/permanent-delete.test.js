// 直连批量的永久删除：runBatch → backend.deleteMemory → permanentDelete。
//
// 只用临时目录里的真实内置后端（按平台从 vendor/ 解出，不联网、不读个人库），
// 覆盖用户实际会踩到的几件事：
//   1) 删除记录时连同库内附件一起删掉，不生成墓碑、备份、临时文件；
//   2) 原件、同名邻居、其他平面、没有登记在本条清单里的文件都不动；
//   3) 修订冲突、取消、并发、附件清单被改动、符号链接都拒绝，并保护其他记录；
//   4) restore 已从批量动作里移除，调它必须直接报错，而不是悄悄软删或复活。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createBackend } from '../lib/abook.js'
import { runBatch } from '../lib/batch.js'

async function fixture(t) {
  const tmp = await realpath(tmpdir())
  const home = await mkdtemp(join(tmp, 'agb-hard-delete-'))
  const root = join(home, 'book')
  t.after(async () => {
    assert.equal(await realpath(home), home)
    assert.equal(dirname(home), tmp)
    assert.match(basename(home), /^agb-hard-delete-\w{6}$/)
    await rm(home, { recursive: true })
  })
  const backend = createBackend({ home, root })
  assert.equal((await backend.raw(['memory', 'paths', '--json'])).json.root, root)
  const plane = 'rules'
  const dir = join(root, 'planes', plane, 'records')
  const tomb = join(root, 'planes', 'tombstones', 'records')
  const seed = async title => (await backend.write({ plane, title, body: 'synthetic data' })).record.id
  // 测试从不传 plan：直连批量按本次目标直接执行，plan 不是执行条件。
  const batch = args => runBatch(backend, args, 'delete-test')
  const attach = async (id, file) => {
    const r = await backend.raw(['attach', 'add', id, file])
    assert.equal(r.ok, true, r.stderr || r.reason)
  }
  const trashTotal = async () => (await backend.raw(['memory', 'trash', '--json'])).json.total
  return { home, backend, root, dir, tomb, seed, batch, attach, trashTotal }
}
const gone = path => assert.rejects(access(path), { code: 'ENOENT' })

// 删除后这一层的目录里不能出现任何以该 ID 命名的残留：记录、附件副本、临时文件。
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

test('直连删除多条：记录与专属附件副本一起消失，原件、邻居、其他平面都不动', async t => {
  const { home, backend, dir, tomb, root, seed, batch, attach, trashTotal } = await fixture(t)
  const a = await seed('同名')
  const b = await seed('同名')
  const c = await seed('邻居')
  const d = await seed('旧版')
  const source = join(home, 'sample.txt')
  await writeFile(source, 'source', { flag: 'wx' })
  for (const id of [a, c]) await attach(id, source)
  // 旧版软删出来的回收站条目（模拟历史数据），删除新版记录不能顺手动它。
  assert.ok((await backend.raw(['memory', 'delete', `--id=${d}`, '--expect-revision=1', '--json'])).ok)
  const previous = await backend.read(d)
  const neighbourBefore = await backend.read(c)
  assert.equal(await trashTotal(), 1)

  // 直连：不预演、不带 plan，同时带字段和分页参数也必须能用（分页/投影对删除没有意义，被过滤）。
  const applied = await batch({ action: 'delete', apply: true, ids: [a, b], projection: 'content', status: 'deleted', limit: 5, offset: 0 })
  assert.equal(applied.ok, true, JSON.stringify(applied))
  assert.equal(applied.apply, true, JSON.stringify(applied))
  assert.equal(applied.changed, 2, JSON.stringify(applied))
  assert.equal(applied.failed, 0)
  assert.deepEqual(applied.items.map(r => [r.id, r.permanent, r.attachments]), [[a, true, 1], [b, true, 0]])
  assert.deepEqual([...applied.ignored_fields].sort(), ['projection', 'status'])

  for (const id of [a, b]) {
    assert.equal((await backend.read(id)).code, 'not_found', `${id} 删除后不该还能读到`)
    await assertNoResidue([dir, tomb], id)
  }
  // 旧回收站条目未被触碰，原件也没被删。
  assert.equal(await trashTotal(), 1)
  assert.deepEqual(await backend.read(d), previous)
  assert.equal(await readFile(source, 'utf8'), 'source')
  assert.equal(await readFile(join(dir, c + '-refs', 'sample.txt'), 'utf8'), 'source')
  const neighbour = await backend.read(c)
  assert.equal(neighbour.record.status, 'active')
  assert.equal(Number(neighbour.record.revision), Number(neighbourBefore.record.revision))
  assert.equal(neighbour.record.title, neighbourBefore.record.title)
  // 其他平面没有跟着掉。
  assert.equal((await backend.raw(['memory', 'list', '--plane=profile', '--json'])).json.total, 0)
  assert.equal((await backend.read(c)).record.plane, 'rules')
})

test('迁移 Markdown 用原文摘要和真实文件名定位，只清除本条旧别名', async t => {
  const { backend, root, dir, tomb, batch } = await fixture(t)
  const path = join(dir, 'staged-legacy.md')
  const alias = join(root, 'legacy_aliases.jsonl')
  const keep = JSON.stringify({ alias: 'other', target_rel: 'planes/rules/records/still.md' })
  const content = key => `[CANONICAL_MEMORY]\n${key}\nTITLE=Legacy\n[/CANONICAL_MEMORY]\n[MEMORY_BODY]\nOld\n[/MEMORY_BODY]\n`
  await writeFile(path, content('ID=C-TEST'))
  await writeFile(join(dir, 'stem.md'), content(''))
  await writeFile(join(dir, 'still.md'), content('ID=C-KEEP'))
  await writeFile(alias, JSON.stringify({ alias: 'former', target_rel: 'planes/rules/records/staged-legacy.md' }) + '\n' + keep + '\n')
  assert.equal((await backend.read('former')).record.id, 'C-TEST')
  await writeFile(join(dir, 'staged-2.md'), content('ID=-ABC_DEF1234'))
  // 直连删除，不预演。
  const applied = await batch({ action: 'delete', apply: true, ids: ['C-TEST', 'stem', '-ABC_DEF1234'] })
  assert.equal(applied.ok, true, JSON.stringify(applied))
  assert.equal(applied.changed, 3, JSON.stringify(applied))
  await gone(join(dir, 'staged-2.md'))
  assert.equal((await backend.read('-ABC_DEF1234')).code, 'not_found')
  await gone(path)
  await gone(join(dir, 'stem.md'))
  assert.equal((await backend.read('former')).code, 'not_found')
  // 只清掉指向本条的那一行，另一个别名原样保留。
  assert.equal(await readFile(alias, 'utf8'), keep + '\n')
  assert.equal((await backend.read('other')).record.id, 'C-KEEP')
  await assertNoResidue([dir, tomb], 'C-TEST')
})

test('同字节数的附件被改写或另一条的别名碰撞，不应删除记录和副本', async t => {
  const { backend, home, root, dir, seed, attach } = await fixture(t)
  const id = await seed('附件漂移')
  const other = await seed('别名冲突')
  const source = join(home, 'sample.txt')
  await writeFile(source, 'before')
  await attach(id, source)
  const { revision } = (await backend.read(id)).record
  const copy = join(dir, id + '-refs', 'sample.txt')
  await writeFile(copy, 'CHANGE')
  // 附件已改：删除必须报冲突且不动副本。
  const drift = await backend.deleteMemory({ id, revision })
  assert.equal(drift.code, 'conflict')
  assert.equal(await readFile(copy, 'utf8'), 'CHANGE')
  assert.equal((await backend.read(id)).record.revision, revision)
  const alias = JSON.stringify({ alias: other, target_rel: `planes/rules/records/${id}.json` })
  await writeFile(join(root, 'legacy_aliases.jsonl'), alias)
  const clash = await backend.deleteMemory({ id: other, revision: 1 })
  assert.equal(clash.ok, false)
  assert.equal((await backend.read(other)).record.id, other)
})

test('无目标不写；修订变化、取消、同一 ID 并发、附件归属不清都保护其他记录', async t => {
  const { backend, dir, home, seed, batch } = await fixture(t)
  // 没有目标就拒绝，不能默认操作全库。
  await assert.rejects(batch({ action: 'delete', limit: 1 }), /不能默认操作全库/)
  const id = await seed('待删除')
  await seed('下一页')
  assert.equal((await backend.read(id)).record.status, 'active')

  const left = id
  const remove = () => backend.deleteMemory({ id: left, revision: 1 })
  // 修订号不符：冲突，不改文件。
  assert.equal((await backend.deleteMemory({ id: left, revision: 2 })).code, 'conflict')
  // 已取消：拒绝。
  assert.equal((await backend.deleteMemory({ id: left, revision: 1, signal: AbortSignal.abort() })).ok, false)
  // 同一 ID 并发：只成功一次，另一次报 not_found。
  const results = await Promise.all([remove(), remove()])
  assert.equal(results.filter(r => r.ok).length, 1)
  assert.equal(results.filter(r => r.code === 'not_found').length, 1)
  assert.equal((await backend.read(id)).code, 'not_found')

  // 附件目录被换成指向库外的符号链接：整个删除必须被拒绝，且不误删别的东西。
  const guarded = await seed('不动的条目')
  const file = join(home, 'unrelated.txt')
  await writeFile(file, 'unrelated')
  await symlink(home, join(dir, guarded + '-refs'), 'dir')
  assert.equal((await backend.deleteMemory({ id: guarded, revision: 1 })).ok, false)
  assert.equal(await readFile(file, 'utf8'), 'unrelated')
  assert.match((await backend.read(guarded)).reason, /符号链接/)
  const actual = JSON.parse(await readFile(join(dir, guarded + '.json'), 'utf8'))
  assert.equal(actual.id, guarded)
  assert.equal(actual.status, 'active')
})

test('restore 已从批量动作移除：任何 restore 调用都直接报错，不软删也不复活', async t => {
  const { backend, seed, batch } = await fixture(t)
  const legacy = await seed('旧版软删')
  await seed('另一条')
  // 先在回收站造一条旧数据，确认 restore 不再能把它拉回来。
  assert.ok((await backend.raw(['memory', 'delete', `--id=${legacy}`, '--expect-revision=1', '--json'])).ok)
  for (const args of [
    { action: 'restore', ids: [legacy] },
    { action: 'restore', plane: 'rules' },
    { action: 'restore', ids: [legacy], apply: true },
  ]) await assert.rejects(batch(args), /action 必须是/)
  assert.equal((await backend.read(legacy)).record.status, 'deleted')
})

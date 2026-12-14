import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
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
  const seed = async title => (await backend.write({ plane, title, body: 'synthetic data' })).record.id
  const batch = args => runBatch(backend, args, 'delete-test')
  return { home, backend, root, dir, seed, batch }
}
const gone = path => assert.rejects(access(path), { code: 'ENOENT' })

test('永久移除多条和专属副本；原件、同名邻居及旧回收站均保留', async t => {
  const { home, backend, dir, root, seed, batch } = await fixture(t)
  const a = await seed('同名'), b = await seed('同名'), c = await seed('邻居'), d = await seed('旧版')
  const source = join(home, 'sample.txt')
  await writeFile(source, 'source', { flag: 'wx' })
  for (const id of [a, c]) assert.ok((await backend.raw(['attach', 'add', id, source])).ok)
  assert.ok((await backend.raw(['memory', 'delete', `--id=${d}`, '--expect-revision=1', '--json'])).ok)
  const previous = await backend.read(d)
  const trash = join(root, 'planes', 'tombstones', 'records')
  const preview = await batch({ action: 'delete', ids: [a,b] })
  assert.ok(preview.plan && !preview.changed)
  await access(join(dir, a + '.json'))
  await access(join(dir, b + '.json'))
  assert.equal(await readFile(join(dir, a + '-refs', 'sample.txt'), 'utf8'), 'source')
  const applied = await batch({ action: 'delete', apply: true, plan: preview.plan })
  assert.equal(applied.changed, 2, JSON.stringify(applied))
  assert.deepEqual(applied.items.map(r => [r.permanent, r.attachments]), [[true, 1], [true, 0]])
  for (const id of [a,b]) {
    assert.equal((await backend.read(id)).code, 'not_found')
    for (const parent of [dir, trash]) {
      await gone(join(parent, id + '.json'))
      await gone(join(parent, id + '-refs'))
    }
    assert.equal((await batch({ action: 'restore', ids: [id] })).plan, undefined)
    assert.equal((await backend.raw(['memory','restore',`--id=${id}`,`--expect-revision=${id === a ? 3 : 2}`,'--json'])).ok, false)
  }
  assert.equal((await backend.raw(['memory','trash','--json'])).json.total, 1)
  assert.deepEqual(await backend.read(d), previous)
  assert.equal(await readFile(source, 'utf8'), 'source')
  assert.equal(await readFile(join(dir, c + '-refs', 'sample.txt'), 'utf8'), 'source')
  assert.equal((await backend.read(c)).record.status, 'active')
})

test('迁移 Markdown 用原文摘要和真实文件名定位，只清除本条旧别名', async t => {
  const { backend, root, dir, batch } = await fixture(t)
  const path = join(dir, 'staged-legacy.md')
  const alias = join(root, 'legacy_aliases.jsonl')
  const keep = JSON.stringify({ alias: 'other', target_rel: 'planes/rules/records/still.md' })
  const content = key => `[CANONICAL_MEMORY]\n${key}\nTITLE=Legacy\n[/CANONICAL_MEMORY]\n[MEMORY_BODY]\nOld\n[/MEMORY_BODY]\n`
  await writeFile(path, content('ID=C-TEST'))
  await writeFile(join(dir, 'stem.md'), content(''))
  await writeFile(join(dir, 'still.md'), content('ID=C-KEEP'))
  await writeFile(alias, JSON.stringify({alias:'former',target_rel:'planes/rules/records/staged-legacy.md'}) + '\n' + keep + '\n')
  assert.equal((await backend.read('former')).record.id, 'C-TEST')
  await writeFile(join(dir, 'staged-2.md'), content('ID=-ABC_DEF1234'))
  const preview = await batch({ action: 'delete', ids: ['C-TEST', 'stem', '-ABC_DEF1234'] })
  const applied = await batch({ action: 'delete', apply: true, plan: preview.plan })
  assert.equal(applied.changed, 3, JSON.stringify(applied))
  await gone(join(dir, 'staged-2.md'))
  assert.equal((await backend.read('-ABC_DEF1234')).code, 'not_found')
  await gone(path)
  await gone(join(dir, 'stem.md'))
  assert.equal((await backend.read('former')).code, 'not_found')
  assert.equal(await readFile(alias, 'utf8'), keep + '\n')
  assert.equal((await backend.read('other')).record.id, 'C-KEEP')
})

test('同字节数的附件被改写或另一条的别名碰撞，不应删除记录和副本', async t => {
  const { backend, home, root, dir, seed } = await fixture(t)
  const id = await seed('附件漂移'), other = await seed('别名冲突')
  const source = join(home, 'sample.txt')
  await writeFile(source, 'before')
  assert.ok((await backend.raw(['attach', 'add', id, source])).ok)
  const { revision } = (await backend.read(id)).record
  const copy = join(dir, id + '-refs', 'sample.txt')
  await writeFile(copy, 'CHANGE')
  assert.equal((await backend.deleteMemory({ id, revision })).code, 'conflict')
  assert.equal(await readFile(copy, 'utf8'), 'CHANGE')
  assert.equal((await backend.read(id)).record.revision, revision)
  const alias = JSON.stringify({ alias: other, target_rel: `planes/rules/records/${id}.json` })
  await writeFile(join(root, 'legacy_aliases.jsonl'), alias)
  assert.equal((await backend.deleteMemory({ id: other, revision: 1 })).ok, false)
  assert.equal((await backend.read(other)).record.id, other)
})

test('无对象不写；修订变化、取消、同一 ID 并发和附件归属不清时保护其他记录', async t => {
  const { backend, dir, home, seed, batch } = await fixture(t)
  const request = { action: 'delete', plane: 'rules', limit: 1 }
  assert.equal((await batch(request)).plan, undefined)
  const id = await seed('待删除')
  await seed('下一页')
  const before = await batch(request)
  assert.equal((await batch({ action: 'delete', apply: true, plan: before.plan })).next_offset, 0)
  const left = (await batch(request)).items[0].id
  const remove = () => backend.deleteMemory({ id: left, revision: 1 })
  assert.equal((await backend.deleteMemory({ id: left, revision: 2 })).code, 'conflict')
  assert.equal((await backend.deleteMemory({ id: left, revision: 1, signal: AbortSignal.abort() })).ok, false)
  const results = await Promise.all([remove(), remove()])
  assert.equal(results.filter(r => r.ok).length, 1)
  assert.equal(results.filter(r => r.code === 'not_found').length, 1)
  assert.equal((await backend.read(id)).code, 'not_found')
  const guarded = await seed('不动的条目')
  const file = join(home, 'unrelated.txt')
  await writeFile(file, 'unrelated')
  await symlink(home, join(dir, guarded + '-refs'), 'dir')
  assert.equal((await backend.deleteMemory({ id: guarded, revision: 1 })).ok, false)
  assert.equal(await readFile(file, 'utf8'), 'unrelated')
  // 任一符号链接都会让 abook 拒绝整层读取，因此直接验临时样本文件。
  assert.match((await backend.read(guarded)).reason, /符号链接/)
  const actual = JSON.parse(await readFile(join(dir, guarded + '.json'), 'utf8'))
  assert.equal(actual.id, guarded)
  assert.equal(actual.status, 'active')
})

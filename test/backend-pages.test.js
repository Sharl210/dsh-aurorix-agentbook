import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { createBackend } from '../lib/abook.js'
import { query } from '../lib/query.js'

async function fixture(t) {
  const base = realpathSync(tmpdir())
  const home = mkdtempSync(join(base, 'aurorix-page-'))
  t.after(() => {
    assert.equal(realpathSync(home), home)
    assert.equal(dirname(home), base)
    assert.ok(home.startsWith(join(base, 'aurorix-page-')))
    rmSync(home, { recursive: true })
  })
  const root = join(home, 'library')
  const b = createBackend({ root, home })
  assert.equal((await b.raw(['memory', 'paths', '--json'])).json.root, root)
  return b
}

test('超过 500 条的同层列表，跨页与检索分页不遗漏、不重复', async t => {
  const b = await fixture(t)
  const { record } = await b.write({ plane: 'rules', title: '--Q', body: '索引词🌷'.repeat(48), readWhen: '--when' })
  const dir = join(b.root, 'planes', 'rules', 'records')
  assert.equal(realpathSync(dir), dir)
  for (let i = 0; i < 501; i++) {
    const id = record.id.slice(0, -8) + i.toString(16).padStart(8, '0')
    writeFileSync(join(dir, id + '.json'), JSON.stringify({ ...record, id, title: `行 ${i}` }), { flag: 'wx' })
  }
  for (const full of [false, true]) {
    const rows = await b.list('rules', { full })
    assert.equal(rows.total, 502, rows.reason)
    assert.equal(new Set(rows.items.map(x => x.id)).size, 502)
    assert.equal((await b.list('rules', { full, offset: 600 })).offset, 502)
  }
  const search = ['memory', 'search', '--plane', 'rules', '--query', '索引词']
  const compact = await query(b, search, {})
  const first = JSON.parse(compact.text)
  assert.equal(first.total, 502)
  assert.equal(first.next_offset, 8)
  const second = JSON.parse((await query(b, [...search, '--offset', '8'], {})).text)
  assert.equal(second.next_offset, 16)
  assert.equal(new Set([...first.items, ...second.items].map(x => x.id)).size, 16)
  const raw = await query(b, [...search, '--limit', '8', '--json'], { view: 'raw' })
  assert.deepEqual(first.items.map(x => x.id), JSON.parse(raw.text).items.map(x => x.id))
  const bytes = [raw, compact].map(x => Buffer.byteLength(x.text))
  t.diagnostic(`相同八条搜索命中，原始/精简 UTF-8 字节：${bytes.join('/')}`)
  assert.ok(bytes[0] > bytes[1])
})

test('单字段、前导横线、码点续读及并发编辑冲突', async t => {
  const b = await fixture(t)
  const body = '花🌷'.repeat(4100)
  const { record: { id } } = await b.write({ plane: 'explicit', title: '--Q', body, readWhen: '--when' })
  const read = ['memory', 'read', '--id', id, '--json']
  assert.equal(JSON.parse((await query(b, [...read, '--field', 'title'], {})).text), '--Q')
  assert.equal(JSON.parse((await query(b, [...read, '--field=content'], {})).text), body)
  const a = JSON.parse((await query(b, read, { content_limit: 8191 })).text)
  const z = JSON.parse((await query(b, read, { content_offset: a.next_content_offset })).text)
  assert.equal(a.content + z.content, body)
  assert.equal(z.next_content_offset, null)
  assert.equal(a.read_when, '--when')
  assert.equal((await b.update({ id, title: '--stale' })).code, 'conflict')
  const results = await Promise.all(['--a', '--b'].map(title => b.update({ id, title, revision: 1 })))
  assert.equal(results.filter(x => x.ok).length, 1)
  assert.equal(results.filter(x => x.code === 'conflict').length, 1)
  assert.equal((await b.read(id)).record.title, results.find(x => x.ok).record.title)
})

test('消息取消不能误删多条、合并后的保留记录或其他层', async t => {
  const b = await fixture(t)
  const source = char => 'dshgo-message-v1-' + char.repeat(32)
  const add = async (key, plane = 'explicit') => (await b.write({ plane, title: '样本', body: '独立记录', readWhen: source(key) })).record.id
  const ids = [await add('a'), await add('a'), await add('b', 'profile'), await add('c')]
  const merged = await b.raw(['memory', 'merge', '--id', ids[3], '--expect-revision', '1', '--into', await add('d'), '--expect-into-revision', '1', '--json'])
  assert.ok(merged.ok, merged.stderr)
  for (const key of ['a', 'b', 'c']) assert.equal((await b.deleteMessageMemory(source(key))).code, 'conflict')
  for (const id of ids) assert.equal((await b.read(id)).record.status, 'active')
})

test('凭据同名新建、尾空白和过期版本不会覆盖已存内容', async t => {
  const b = await fixture(t)
  const draft = { ident: 'example-entry', purpose: '--fixture', body: ' one\ntwo', expectedVersion: null }
  const saved = await b.vaultPut(draft)
  assert.ok(saved.ok)
  assert.equal((await b.vaultPut(draft)).code, 'conflict')
  const next = { ...draft, expectedVersion: saved.version }
  for (const suffix of [' ', '\n', '\r\n', '\u0085', '\uFEFF']) assert.equal((await b.vaultPut({ ...next, body: 'bad' + suffix })).code, 'invalid')
  assert.equal((await b.vaultGet(draft.ident)).record.body, draft.body)
  const results = await Promise.all(['a', 'b'].map(body => b.vaultPut({ ...next, body })))
  assert.equal(results.filter(x => x.ok).length, 1)
  assert.equal(results.filter(x => x.code === 'conflict').length, 1)
  assert.equal((await b.vaultDelete(next)).code, 'conflict')
  assert.equal((await b.vaultGet(draft.ident)).record.body, results[0].ok ? 'a' : 'b')
})

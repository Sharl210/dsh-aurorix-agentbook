import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { buildSnapshot, DEFAULT_MANUAL, DEFAULT_PROTOCOL, librarySignature } from '../lib/snapshot.js'
import { expandThemeId, MEMORY_CONTEXT, memoryFrame } from '../lib/memory-context.js'

const wrap = (text) => ({
  role: 'user', source: { kind: 'runtime-context', sections: [{ name: MEMORY_CONTEXT, text }] }, content: [{ type: 'text', text }],
})
const payload = (text) => JSON.parse(text.split('\n')[1])
const resident = ['soul', 'profile', 'explicit']
const lower = ['rules', 'long_term', 'episodic']
const build = (planes, options) => buildSnapshot((plane, query) => {
  assert.deepEqual(query, { full: resident.includes(plane) }, 'never cap or request full lower-plane bodies')
  return { ok: true, items: planes[plane] ?? [] }
}, options)

function fixture() {
  const counts = { soul: 7, profile: 6, explicit: 29, rules: 89, long_term: 411, episodic: 107 }
  return Object.fromEntries(Object.entries(counts).map(([plane, count]) => [plane,
    Array.from({ length: count }, (_, i) => ({
      plane, id: `${plane}-${i}`, revision: '1',
      title: resident.includes(plane) ? `${plane} 固定约定 ${i}` : `非驻留 ${plane} ${i}：版本更新后需要核对的行为与验证记录`,
      content: resident.includes(plane) ? `${plane} 正文 ${i}：${'测试约定包含适用条件、禁止事项及例外。'.repeat(8)}` : `隐藏的正文 ${i}`,
    })),
  ]))
}

// Deliberately vary the cluster assignments without changing a single record.
const themesFor = (rows, offset) => async () => ({
  ok: true, supportsCluster: true,
  clusters: Array.from({ length: 48 }, (_, i) => ({
    id: `theme-${(offset + i + 1).toString(16).padStart(12, '0')}`,
    phrase: `主题${i}`,
    members: rows.slice(offset + i * 4, offset + i * 4 + 4).map(({ plane, id }) => ({ plane, id })),
  })),
})

test('649 条：默认不算句云，不给下三层标题，常驻原文齐全；重排和热度不会造成差量', async (t) => {
  const planes = fixture()
  const compact = await build(planes, {
    access: { records: () => assert.fail('默认快照不依赖检索热度') },
    themes: () => assert.fail('默认快照不得探测或计算句云'),
  })
  const full = memoryFrame([], compact.projection)
  assert.equal(compact.text, full)
  assert.deepEqual(compact.stats, { total: 649, resident: 42, index: 607, folded: 0 })
  assert.equal(compact.themeRefs, null)
  assert.doesNotMatch(full, /非驻留|隐藏的正文|主题|theme-open/)
  const { put } = payload(full)
  assert.deepEqual(put.status.map(([name, value]) => [name, Number(value.split('@')[0])]).sort(),
    lower.map((name) => [name, planes[name].length]).sort())
  for (const plane of resident) {
    assert.deepEqual(put[plane].map(([, title, content]) => [title, content]).sort(),
      planes[plane].map(({ title, content }) => [title, content]).sort())
  }
  const indexed = await build(planes, { includeIndex: true, themes: themesFor(planes.long_term, 0) })
  const indexedFull = memoryFrame([], indexed.projection)
  assert.equal(indexed.stats.folded, 192)
  assert.match(indexedFull, /非驻留 rules 0/)
  assert.doesNotMatch(indexedFull, /隐藏的正文/)
  assert.ok(Buffer.byteLength(full) < Buffer.byteLength(indexedFull) * 0.5)
  const changedGrouping = { themes: themesFor(planes.long_term, 96) }
  const alternative = await build(planes, { includeIndex: true, ...changedGrouping })
  const noisy = memoryFrame([wrap(indexedFull)], alternative.projection)
  assert.ok(Buffer.byteLength(noisy) > 10000)
  for (const rows of Object.values(planes)) {
    rows.reverse()
    for (const r of rows) Object.assign(r, { updated_at: 1000, hits: 999 })
  }
  const same = await build(planes, changedGrouping)
  assert.equal(same.text, full)
  assert.equal(memoryFrame([wrap(full)], same.projection), '')
  planes.long_term[0].revision = '2'
  const edited = await build(planes)
  const delta = memoryFrame([wrap(full)], edited.projection)
  assert.deepEqual(Object.keys(payload(delta).put), ['status'])
  assert.deepEqual(payload(delta).put.status.map(([plane]) => plane), ['long_term'])
  assert.ok(Buffer.byteLength(delta) < 240)
  assert.equal(memoryFrame([wrap(full), wrap(delta)], edited.projection), '')
  assert.equal(memoryFrame([wrap(delta)], edited.projection), edited.text)
  t.diagnostic(`649 条合成数据：扩展索引/默认 full ${Buffer.byteLength(indexedFull)}/${Buffer.byteLength(full)} B；只改分组 ${Buffer.byteLength(noisy)}/0 B；下层编辑 ${Buffer.byteLength(delta)} B`)
})

test('只改正文、同名替换、移动及删除最后一条均可见；无 revision 的旧回调也支持原文变更', async () => {
  const item = { id: 'a', title: '同名', content: '之前' }
  const original = await build({ rules: [item] })
  for (const mutation of [{ content: '之后' }, { id: 'b' }, { title: '新名' }, { read_when: '新条件' }]) {
    const next = await build({ rules: [{ ...item, ...mutation }] })
    const patch = payload(memoryFrame([wrap(original.text)], next.projection))
    assert.equal(patch.put.status.length, 1)
    assert.equal(patch.put.status[0][0], 'rules')
    assert.deepEqual(patch.drop, {})
  }
  const moved = await build({ rules: [{ ...item, status: 'deleted' }], episodic: [item] })
  const patch = payload(memoryFrame([wrap(original.text)], moved.projection))
  assert.deepEqual(patch.drop, { status: ['rules'] })
  assert.equal(patch.put.status[0][0], 'episodic')
  const removed = await build({})
  assert.deepEqual(payload(memoryFrame([wrap(moved.text)], removed.projection)).drop, { status: ['episodic'] })
})

test('超过旧 40 条上限仍可见；只撤回目标键，手动限制时披露和更新未显示项', async () => {
  const rows = Array.from({ length: 45 }, (_, i) => ({ id: `row${i}`, title: `约定${i}`, content: `正文${i}` }))
  const all = await build({ explicit: rows })
  const { explicit } = payload(all.text).put
  assert.equal(explicit.length, 45)
  const removed = await build({ explicit: rows.map((r, i) => i === 44 ? { ...r, status: 'deleted' } : r) })
  const delta = memoryFrame([wrap(all.text)], removed.projection)
  assert.deepEqual(payload(delta).drop, { explicit: [explicit.find(([, title]) => title === '约定44')[0]] })
  assert.deepEqual(payload(delta).put, {})
  assert.doesNotMatch(delta, /正文44/)
  const limited = await build({ explicit: rows }, { residentLimit: 2 })
  assert.equal(payload(limited.text).put.explicit.length, 2)
  assert.match(limited.text, /未载.*43@/)
  rows.at(-1).content = '修改了省略的记录'
  const next = await build({ explicit: rows.toReversed() }, { residentLimit: 2 })
  const patch = payload(memoryFrame([wrap(limited.text)], next.projection))
  assert.deepEqual(Object.keys(patch.put), ['status'])
  assert.equal(patch.put.status[0][0], 'explicit')
})

test('手动索引允许按短号展开完整主题；无效编号不能使成员消失', async () => {
  const planes = fixture()
  const expanded = await build(planes, { includeIndex: true, themes: themesFor(planes.long_term, 0) })
  assert.match(expanded.text, /theme-open/)
  const { put } = payload(memoryFrame([], expanded.projection))
  assert.deepEqual(put.theme.map(([code]) => expandThemeId(code)).sort(), [...expanded.themeRefs.ids].sort())
  const state = await themesFor(planes.long_term, 0)()
  state.clusters[0].id = 'not-a-theme-id'
  const partial = await build(planes, { includeIndex: true, themes: async () => state })
  assert.match(partial.text, /非驻留 long_term 0：/)
  assert.equal(partial.stats.folded, 188)
})

test('平面异常、缺页或重复记录不得伪装成有效空快照；不读取凭据平面', async () => {
  for (const result of [{ ok: false }, { ok: true }, { ok: true, total: 501, items: [] },
    { ok: true, items: [{ id: 'a', content: '重复' }, { id: 'a', content: '重复' }] }, { ok: true, items: [{ id: 'a', plane: 'credentials' }] }]) {
    await assert.rejects(() => buildSnapshot(() => result), /读取失败|未读全|重复|平面不符/)
  }
  await assert.rejects(() => build({ profile: [{ id: 'no-body', revision: 1 }] }), /缺少常驻正文/)
  await assert.rejects(() => build({ rules: [{ id: 'no-revision' }] }), /缺少版本信息/)
  const seen = []
  await buildSnapshot((plane) => { seen.push(plane); return { ok: true, items: [] } })
  assert.deepEqual(seen, [...resident, ...lower])
})

test('默认手册仅按直接请求保存，不诱导自动写入、总结或无关检索', () => {
  assert.equal(DEFAULT_PROTOCOL, '')
  assert.match(DEFAULT_MANUAL, /仅在当前用户直接明确要求.*记住.*记下来.*保存到记忆库.*指定内容/)
  assert.match(DEFAULT_MANUAL, /禁止自动写入.*小结/)
  assert.match(DEFAULT_MANUAL, /需要历史信息.*aurorix_recall/)
  assert.match(DEFAULT_MANUAL, /aurorix_batch/)
  assert.doesNotMatch(DEFAULT_MANUAL, /宁可多写|不需要任何人批准|顺手写|默认动作/)
  assert.ok(Buffer.byteLength(DEFAULT_MANUAL) < 1200)
})

test('换平面、同长改名也更新指纹，重复读取不改变指纹', (t) => {
  const parent = resolve(tmpdir())
  const dir = mkdtempSync(join(parent, 'snapshot-signature-'))
  t.after(() => {
    assert.equal(dirname(resolve(dir)), parent)
    rmSync(dir, { recursive: true, force: true })
  })
  const signature = (name, plane, file) => {
    const root = join(dir, name)
    const records = join(root, 'planes', plane, 'records')
    mkdirSync(records, { recursive: true })
    const path = join(records, file)
    writeFileSync(path, 'fixture')
    utimesSync(path, 1000, 1000)
    const sig = librarySignature(root)
    assert.equal(librarySignature(root), sig)
    return sig
  }
  const before = signature('a', 'soul', 'a.md')
  assert.notEqual(signature('b', 'profile', 'a.md'), before)
  assert.notEqual(signature('c', 'soul', 'b.md'), before)
})

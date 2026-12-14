import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expandThemeId, memoryContribution, memoryFrame, MEMORY_CONTEXT, projectMemory } from '../lib/memory-context.js'

const wrap = (text, kind = 'runtime-context', other = []) => ({
  role: 'user', source: { kind, sections: [...other, { name: MEMORY_CONTEXT, text }] }, content: [{ type: 'text', text }],
})
const payload = (text) => JSON.parse(text.split('\n')[1])
const build = (options = {}) => projectMemory({ resident: [], titles: [], themes: [], status: [], ...options })
const base = build({
  resident: [{ id: 'resident', plane: 'soul', title: '原则', content: '旧正文' }],
  titles: [['rules', ['删除项', '同名', '同名']], ['long_term', ['移层项']]],
  themes: [{ id: 'theme-a1b2c3d4e5f6', phrase: '旧主题' }],
})
const updated = build({
  resident: [{ id: 'resident', plane: 'soul', title: '原则', content: '新正文' }],
  titles: [['rules', ['同名', '新规则']], ['episodic', ['移层项']]],
  themes: [{ id: 'theme-a1b2c3d4e5f7', phrase: '新主题' }],
})

test('差量覆盖编辑、删除、换层、同名计数与句云替换', () => {
  const full = memoryFrame([], base)
  const { put } = payload(full)
  assert.equal(put.soul[0][2], '旧正文')
  assert.equal(expandThemeId(put.theme[0][0]), 'theme-a1b2c3d4e5f6')
  const messages = [wrap(full)]
  const delta = memoryFrame(messages, updated)
  assert.match(delta, /^\[aurorix-memory delta /)
  const patch = payload(delta)
  assert.equal(patch.put.soul[0][0], put.soul[0][0])
  assert.equal(patch.put.soul[0][2], '新正文')
  assert.deepEqual(patch.put.rules, [['同名'], ['新规则']])
  assert.deepEqual(patch.drop.rules, ['删除项'])
  assert.deepEqual(patch.drop.long_term, ['移层项'])
  assert.deepEqual(patch.put.episodic, [['移层项']])
  assert.deepEqual(patch.drop.theme, [put.theme[0][0]])
  assert.equal(expandThemeId(patch.put.theme[0][0]), 'theme-a1b2c3d4e5f7')
  assert.equal(memoryFrame([...messages, wrap(delta)], updated), '')
  assert.equal(memoryFrame([...messages, wrap(delta), wrap(delta)], updated), '')
})

test('普通消息、摘要、空壳或丢了中间差量都不算有效基线', () => {
  const full = memoryFrame([], base)
  for (const kind of ['user', 'compact-checkpoint']) {
    assert.equal(memoryFrame([wrap(full, kind)], base), full)
  }
  const redacted = wrap(full)
  redacted.content = [{ type: 'text', text: full.split('\n')[0] }]
  assert.equal(memoryFrame([redacted], base), full)
  const delta = memoryFrame([wrap(full)], updated)
  assert.match(memoryFrame([wrap(delta)], updated), /^\[aurorix-memory full /)
  const empty = build()
  const next = memoryFrame([wrap(full), wrap(delta)], empty)
  assert.match(memoryFrame([wrap(full), wrap(next)], empty), /^\[aurorix-memory full /)
})

test('仅在其他贡献完全相同时复用宿主上下文，不重复追加记忆', () => {
  const full = memoryFrame([], base)
  const others = [{ name: 'environment', text: 'dir A' }]
  const messages = [wrap(full, 'runtime-context', others)]
  assert.equal(memoryContribution(messages, base, () => others), full)
  assert.equal(memoryContribution(messages, base, () => [{ name: 'environment', text: 'dir B' }]), '')
  assert.match(memoryContribution(messages, updated, () => others), /^\[aurorix-memory delta /)
})

test('注入预算不截断记录，明确标出未注入内容', () => {
  const projection = build({ titles: [['rules', ['短标题', '很长的正文'.repeat(500)]]], maxContextBytes: 1500 })
  const full = memoryFrame([], projection)
  assert.ok(Buffer.byteLength(full, 'utf8') <= 1500)
  const { put } = payload(full)
  assert.deepEqual(put.rules, [['短标题']])
  assert.equal(put.status[0][0], 'budget')
})

test('升级旧标题帧或遇到最新帧被删改时，仅补一次可验证的新基线', () => {
  const old = memoryFrame([], base).replace('"schema":2', '"schema":1')
  assert.equal(payload(old).schema, 1)
  const current = memoryFrame([], updated)
  const changed = memoryFrame([wrap(old)], updated)
  assert.equal(changed, current)
  assert.doesNotMatch(changed, /旧正文|删除项/)
  assert.equal(memoryFrame([wrap(old), wrap(changed)], updated), '')
  // Even an older valid full is not a reason to trust a later broken chain.
  for (const broken of [wrap(old), wrap('broken'), wrap(current.replace('新正文', '伪造')), { ...wrap(current), content: [] }]) {
    assert.equal(memoryFrame([wrap(current), broken], updated), current)
    assert.equal(memoryFrame([broken, wrap(current)], updated), '')
  }
})

test('只改适用条件也更新同一键；保留原文空白，隐藏会话内部定位符', () => {
  const prefix = `dshgo-message-v1-${'a'.repeat(32)}`
  const entry = { id: 'code', plane: 'explicit', title: '按条件执行', content: '    保留缩进\n\n' }
  const make = (read_when) => build({ resident: [{ ...entry, read_when }] })
  const full = memoryFrame([], make(prefix))
  const [row] = payload(full).put.explicit
  assert.deepEqual(row.slice(1), [entry.title, entry.content])
  const edited = make(`${prefix}\n仅用于项目甲`)
  const delta = memoryFrame([wrap(full)], edited)
  assert.deepEqual(payload(delta).put.explicit, [[...row, '仅用于项目甲']])
  assert.ok(!delta.includes(prefix))
  assert.equal(memoryFrame([wrap(full), wrap(delta)], make('仅用于项目甲')), '')
})

test('超大记录不挤掉后续短约定，省略项编辑仍通知；帧预算不能截断 JSON', () => {
  const small = { id: 'small', plane: 'explicit', title: '短约定', content: '短正文' }
  const make = (value) => build({
    resident: [{ ...small, id: 'big', content: value.repeat(2000) }, small], maxContextBytes: 530,
  })
  const full = memoryFrame([], make('🍊'))
  assert.ok(Buffer.byteLength(full) <= 530)
  assert.equal(payload(full).put.explicit[0][2], small.content)
  assert.match(payload(full).put.status[0][1], /未载.*1@/)
  const delta = memoryFrame([wrap(full)], make('🍋'))
  assert.equal(payload(delta).put.status[0][0], 'budget')
  assert.doesNotMatch(delta, /短正文|🍊|🍋/)
  assert.throws(() => build({ maxContextBytes: 15 }), /maxContextBytes/)
})

test('大撤回超过单帧预算时全量重置，不能重送旧记录或发超大 drop', () => {
  const old = build({ titles: [['rules', Array.from({ length: 90 }, (_, i) => `撤回旧标题 ${i}`)]] })
  const full = memoryFrame([], old)
  const empty = build({ maxContextBytes: 400 })
  const reset = memoryFrame([wrap(full)], empty)
  assert.ok(Buffer.byteLength(reset) <= 400)
  assert.equal(reset, memoryFrame([], empty))
  assert.deepEqual(payload(reset).put, {})
  assert.equal(memoryFrame([wrap(full), wrap(reset)], empty), '')
})

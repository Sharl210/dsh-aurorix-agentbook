import assert from 'node:assert/strict'
import test from 'node:test'
import { GUIDE, GUIDE_INDEX } from '../lib/guide.js'
import { CURATION_MANUAL } from '../lib/curation.js'
import { capabilityText, capabilityTable, describeAll, driftOf } from '../lib/capability.js'
import { query } from '../lib/query.js'
import { runBatch } from '../lib/batch.js'

test('八章按需手册共享能力地图与整理正文，保留本人明确授权的边界', () => {
  assert.deepEqual(GUIDE_INDEX.map(({ name }) => name), [
    'capability', 'tools', 'preload', 'write', 'integrity', 'maintenance', 'root', 'cli',
  ])
  assert.equal(GUIDE.capability, capabilityText())
  assert.equal(GUIDE.maintenance, CURATION_MANUAL)
  assert.match(GUIDE.write, /当前.*本人.*明确.*记住.*记下来/)
  assert.match(GUIDE.write, /不扩写/)
  assert.match(GUIDE.write, /面板.*\/remember/)
  assert.match(GUIDE.preload, /rules.*long_term.*episodic.*计数.*版本/)
  assert.match(GUIDE.preload, /默认最多 4 条短摘要/)
  assert.match(GUIDE.maintenance, /整理不授权新增、删除或恢复/)
  assert.match(GUIDE.maintenance, /非原子.*部分成功.*不自动回滚/)
  assert.match(GUIDE.maintenance, /单页|本页/)
  assert.match(GUIDE.maintenance, /ignored_fields.*不需要因此重试/)
  assert.match(GUIDE.maintenance, /确认删除.*原页/)
  for (const chapter of [GUIDE.maintenance, GUIDE.capability, GUIDE.cli]) {
    assert.match(chapter, /永久删除.*(?:不能|无法)恢复/)
    assert.match(chapter, /--id.*保留.*--into.*被并/)
    assert.match(chapter, /不透传/)
  }
  for (const { name } of GUIDE_INDEX) {
    assert.doesNotMatch(GUIDE[name], /aurorix_sh|MCP|attach (?:sync|refs)|--move\b|宁可多写|必须召回|结束后留一条/)
  }
})

test('手册中的单条分段示例能按码点续读，精简和全字段分别可用', async () => {
  const example = JSON.parse(GUIDE.integrity.match(/\{"argv":\[[^\]]+\],"content_offset":[^}]+\}/)[0])
  const content = '🌟'.repeat(example.content_limit) + '末尾'
  const json = { id: 'ID', plane: 'rules', revision: 3, title: '测试', content, status: 'active', other: true }
  const mock = { async raw(argv) {
    assert.deepEqual(argv, ['memory', 'read', '--id', 'ID', '--json'])
    return { ok: true, json, stdout: JSON.stringify(json) }
  } }
  const read = async args => JSON.parse((await query(mock, example.argv, args)).text)
  const first = await read(example)
  assert.equal(first.next_content_offset, example.content_limit)
  assert.equal(first.other, undefined)
  const last = await read({ ...example, content_offset: first.next_content_offset })
  assert.equal(last.next_content_offset, null)
  assert.equal(first.content + last.content, content)
  assert.deepEqual(await read({ view: 'raw' }), json)
})

test('维护示例在内存后端可单页预演、用同一动作应用并核对修订', async () => {
  const [preview, apply] = [...CURATION_MANUAL.matchAll(/\{"action":"update",.*?\}(?=。)/g)].map(([text]) => JSON.parse(text))
  let record = { id: 'ID', plane: 'rules', status: 'active', revision: 3, title: '旧标题' }
  const mock = { async raw(argv) {
    assert.equal(argv[0], 'memory')
    assert.ok(argv.includes('--id=ID'))
    if (argv[1] === 'update') {
      assert.ok(argv.includes('--expect-revision=3'))
      assert.ok(argv.includes('--title=新标题'))
      record = { ...record, title: '新标题', revision: 4 }
    } else assert.equal(argv[1], 'read')
    return { ok: true, json: record }
  } }
  const planned = await runBatch(mock, preview, 'guide')
  assert.ok(planned.plan)
  assert.equal(record.revision, 3)
  const result = await runBatch(mock, { ...apply, plan: planned.plan }, 'guide')
  assert.equal(result.changed, 1)
  assert.equal(result.items[0].revision, 4)
})

test('后端契约查询与顶层漂移检查保留，模型工具名不混进后端命令', async () => {
  const mock = { async raw([action, name]) {
    if (action === 'commands') return { ok: true, stdout: 'memory\nextra\n' }
    assert.equal(action, 'describe')
    return { ok: true, stdout: `${name} 测试\n用法：${name} read\n参数：--id --json\n分页：不分页\nJSON：支持` }
  } }
  const result = await describeAll(mock)
  assert.deepEqual(result.commands.memory, {
    usage: 'memory read', summary: '测试', params: ['--id', '--json'], paged: false, json: true,
  })
  const drift = driftOf(result)
  assert.equal(drift.ok, false)
  assert.deepEqual(drift.uncovered, ['extra'])
  assert.ok(drift.missing.includes('attach'))
  assert.ok(!drift.missing.some(name => name.startsWith('aurorix_')))
  const attachments = capabilityTable().filter(c => c.name.startsWith('attach ')).map(c => c.name)
  assert.deepEqual(attachments.sort(), ['attach add', 'attach check', 'attach get', 'attach list', 'attach path', 'attach rm'])
})

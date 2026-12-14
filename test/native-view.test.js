import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { PLANES } from '../lib/abook.js'
import { clip, memoryData, memoryView, PAGE_CHARS, PAGE_SIZE, pageCount, pageSlice, splitPages } from '../lib/view.js'

const kit = (name) => import(process.env.DSH_GO_PLUGIN_KIT
  ? pathToFileURL(join(process.env.DSH_GO_PLUGIN_KIT, 'lib', name)).href
  : `../../../../skills/dsh-go-plugin/kit/lib/${name}`)
const { SchemaSet } = await kit('json-schema.js')
const { checkView } = await kit('view-check.js')
const schemas = new SchemaSet()
const components = ['form', 'textField', 'select', 'list', 'actions', 'collapsible']

test('加号是静态面板链接，原有会话及功能入口不变', () => {
  const { dshGo } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  assert.deepEqual(schemas.validate(dshGo, 'manifest.schema.json'), [])
  const c = dshGo.contributes
  assert.deepEqual(c['composer.tools'], [{ id: 'mem-open', label: { zh: '记忆库', en: 'Memory' }, icon: 'book', panel: 'memory-home' }])
  assert.deepEqual(c.panels[0].placement, ['session.tab', 'features'])
})

test('分页、截短和按页改写不拆开 Unicode 代理对', () => {
  const source = ('甲'.repeat(PAGE_CHARS - 1) + '🧠').repeat(6)
  const pages = splitPages(source)
  assert.equal(pages[0].length, PAGE_CHARS - 1)
  assert.equal(pages.join(''), source)
  assert.equal(pageCount(source), pages.length)
  pages.forEach((part, index) => {
    assert.equal(pageSlice(source, index).text, part)
    assert.ok(part.length <= PAGE_CHARS && part.isWellFormed())
  })
  assert.ok(clip(source, PAGE_CHARS + 1).isWellFormed())
})

const memory = { kind: 'memory', id: 'M-1234567890-' + 'a'.repeat(64), title: '读书笔记', readWhen: '整理资料时',
  plane: 'explicit', updated: '2026-01-01', body: '长'.repeat(25000), revision: 3 }
const secret = 'synthetic-private-value'
const credential = { kind: 'vault', title: 'demo', id: 'demo', purpose: 'demo purpose', version: '1', body: secret, bytes: secret.length }
const items = Array.from({ length: PAGE_SIZE }, (_, i) => ({ id: `${memory.id}${i}`, plane: 'long_term',
  title: '复'.repeat(78) + '🧠'.repeat(10), preview: '段'.repeat(500), ident: '验'.repeat(118) + i, purpose: '用'.repeat(400) }))
const home = { ok: true, hasCredentialPlane: true, total: 123456, planes: { explicit: 123456 },
  inject: { enabled: true, bytes: 25000, stats: { resident: 1, index: 2 }, text: 'snapshot-no-leak' } }
const page = { items, loaded: true, offset: PAGE_SIZE, total: PAGE_SIZE * 3 }
const details = (detail) => ({ detail, detailPage: 0 })
const states = [
  ['initial', {}], ['home', home], ['unreadable', { ok: false, loadedAt: 1 }],
  ['search', { ...home, query: '搜索', hits: items, searchOffset: 8, searchTotal: 20, searchIncomplete: true }],
  ...PLANES.map((layer) => [layer, { layer, browse: page }]),
  ['empty', { layer: 'soul', browse: { loaded: true, items: [] } }],
  ['error', { layer: 'soul', browse: { loaded: true, error: true } }],
  ['loading', { layer: 'rules', browse: { loaded: false } }],
  ['vault', { layer: 'credentials', vault: { ...page, query: 'test', incomplete: true } }],
  ['vault-error', { layer: 'credentials', vault: { error: true, loaded: true } }],
  ['inject', details({ kind: 'inject', body: '快照'.repeat(25000), title: 'Snapshot', bytes: 150000 })],
  ['oversized-metadata', { ...details({ ...memory, title: '长'.repeat(25000), readWhen: '读'.repeat(30000) }),
    detailEditing: true, detailPages: splitPages(memory.body), editKey: 'edit_' + 'a'.repeat(32) }],
  ...[memory, credential].flatMap((detail) => [
    [detail.kind, details(detail)],
    [`edit-${detail.kind}`, { ...details(detail), detailEditing: true, detailPages: splitPages(detail.body), editKey: 'edit_' + 'b'.repeat(32) }],
    [`delete-${detail.kind}`, { ...details(detail), detailDelete: { target: detail, token: 'nonce' } }],
  ]),
]

for (const locale of ['zh-CN', 'en-US']) {
  test(`${locale} 原生各页通过官方 schema、组件与绑定检查，数据不超 patch 预算`, (t) => {
    let maxView = 0, maxData = 0, maxComponents = 0, count = 0
    for (const caps of [{ locale, components }, { locale, components: ['list'] }]) {
      for (const [label, state] of states) {
        if (state.detailEditing && !caps.components.includes('form')) continue
        const view = memoryView(state, caps)
        const data = memoryData(state, caps)
        const errors = schemas.validate(view, 'view.schema.json')
        assert.deepEqual(errors, [], `${label}: ${JSON.stringify(errors)}`)
        const report = checkView(view, { data, lang: locale.slice(0, 2), budget: 'panel' })
        // 宿主为语义强调色和警告色自动提高对比度，允许该说明；不放过其他诊断。
        const issues = report.issues.filter((issue) => !(issue.kind === 'note' && /^(light|dark).*4\.5:1/.test(issue.message)))
        assert.deepEqual(issues, [], `${label}: ${JSON.stringify(report)}`)
        assert.ok(report.ok && !report.placeholders && !report.truncated, `${label}: ${JSON.stringify(report)}`)
        const serialized = JSON.stringify(data)
        assert.ok(Buffer.byteLength(serialized) < 16384, label)
        assert.ok(!serialized.includes('snapshot-no-leak'))
        if (label !== 'edit-vault') assert.ok(!serialized.includes(secret), label)
        if (label === 'inject') assert.doesNotMatch(JSON.stringify(view), /detail-edit|detail-delete/)
        if (label === 'home') assert.doesNotMatch(data.inject.stats, /索引|index/)
        maxData = Math.max(maxData, Buffer.byteLength(serialized))
        maxView = Math.max(maxView, report.bytes)
        maxComponents = Math.max(maxComponents, report.components)
        count++
      }
    }
    t.diagnostic(JSON.stringify({ count, maxView, maxData, maxComponents }))
  })
}

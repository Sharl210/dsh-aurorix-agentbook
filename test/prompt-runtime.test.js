import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { createBackend } from '../lib/abook.js'
import { attachHost } from '../lib/host.js'

const modules = process.env.DSH_RUNTIME_MODULES

test('真实 DSH 提示词：首轮等快照、库更新当前请求自动生效、未变不重复', { skip: !modules }, async () => {
  const load = (p) => import(pathToFileURL(join(modules, '@deepseek-ai', p, 'lib', 'index.js')).href)
  const { Context } = await load('cordis')
  const { SystemPrompt, renderPrompt } = await load('dsh-system-prompt')
  const { SessionStore } = await load('dsh-session-store')
  const { SessionProjectionRegistry } = await load('dsh-session-projection')
  const { PersistedSessionDataService } = await load('dsh-session-data-persisted')
  const persistence = await load('dsh-session-persistence-jsonl')
  const home = mkdtempSync(join(tmpdir(), 'agb-prompt-runtime-'))
  const backend = createBackend({ root: join(home, 'library'), home })
  const seed = await backend.write({ plane: 'soul', title: '首轮样本', body: 'FIRST_PROMPT_MEMORY_SENTINEL' })
  assert.ok(seed.ok)

  const ctx = new Context()
  const handles = []
  for (const [service, config] of [[SessionStore, {}], [persistence, { root: join(home, 'sessions') }],
    [PersistedSessionDataService, {}], [SessionProjectionRegistry, {}], [SystemPrompt, {}]]) {
    const handle = ctx.plugin(service, config)
    handles.unshift(handle)
    await handle
  }
  let releaseInitialRead
  const gate = new Promise((resolve) => { releaseInitialRead = resolve })
  let listCalls = 0
  const heldBackend = { root: backend.root, raw: (...args) => backend.raw(...args), list: async (...args) => {
    listCalls++
    await gate
    return backend.list(...args)
  } }
  let host
  const plugin = ctx.plugin((scope) => {
    host = attachHost(scope, { backend: heldBackend, config: { injectManual: false, statePath: join(home, 'access.json') } })
  })
  await plugin
  try {
    const initial = ctx.systemPrompt.assemble()
    // While this real async prewarm is held, there is no snapshot to substitute.
    assert.equal(host.snapshot().text, '')
    releaseInitialRead()
    const first = await initial
    assert.match(renderPrompt(first), /FIRST_PROMPT_MEMORY_SENTINEL/)
    assert.equal(first.contexts.filter((x) => x.name === 'aurorix-memory-snapshot').length, 0)

    const updated = await backend.write({ plane: 'explicit', title: '库更新样本', body: 'NEXT_PROMPT_MEMORY_SENTINEL' })
    assert.ok(updated.ok)
    // No manual refresh, polling or time delay after the write.
    const second = await ctx.systemPrompt.assemble()
    const text = renderPrompt(second)
    assert.match(text, /NEXT_PROMPT_MEMORY_SENTINEL/)
    assert.equal(second.sections.filter((x) => x.name === 'aurorix-memory-snapshot').length, 1)
    assert.equal(text.match(/FIRST_PROMPT_MEMORY_SENTINEL/g)?.length, 1)
    const loads = listCalls
    assert.equal(renderPrompt(await ctx.systemPrompt.assemble()), text)
    assert.equal(listCalls, loads)
  } finally {
    releaseInitialRead()
    await plugin.dispose()
    for (const handle of handles) await handle.dispose()
  }
})

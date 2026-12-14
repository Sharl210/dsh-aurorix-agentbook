import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { createBackend } from '../lib/abook.js'
import { attachHost } from '../lib/host.js'
import { messageKey, readConversationExcerpt } from '../lib/message-memory.js'

const modules = process.env.DSH_RUNTIME_MODULES || '/opt/dsh/node_modules'
const runtimeEntry = (pkg) => join(modules, '@deepseek-ai', pkg, 'lib', 'index.js')
const load = (pkg) => import(pathToFileURL(runtimeEntry(pkg)).href)
const skip = !process.env.DSH_RUNTIME_MODULES && !existsSync(runtimeEntry('dsh-agent-loop'))
  ? 'Installed DSH not found; set DSH_RUNTIME_MODULES to its node_modules directory'
  : false

const FULL = '[aurorix-memory full '
const DELTA = '[aurorix-memory delta '
const BEFORE = 'BEFORE_EDIT_ADMISSION_SENTINEL'
const AFTER = 'AFTER_EDIT_ADMISSION_SENTINEL'
const UNCHANGED = 'UNCHANGED_ADMISSION_SENTINEL'
const provider = 'aurorix-admission-local'
const model = 'admission-capture'
const textOf = (message) => message.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n')
const fullMarker = (message) => textOf(message).match(/\[aurorix-memory full [^\]\n]+\]/)?.[0]
const memoryMessages = (messages, marker) => messages.filter((message) => (
  message.source?.kind === 'runtime-context' && textOf(message).includes(marker)
))
// Only attachHost contributes runtime context in this composition, so count even
// markerless runtime-context messages (e.g. an accidental host "cleared" snapshot).
const runtimeContextIds = (messages) => messages.filter((message) => (
  message.source?.kind === 'runtime-context'
)).map((message) => message.id)

async function setupRuntime(directory, backend, signal) {
  const [
    { Context }, { AgentRegistry }, { AgentLoop }, { LlmAdapter, LlmRuntime, createUserMessage },
    { SessionStore }, { SessionProjectionRegistry }, persistence, { PersistedSessionDataService },
    { SystemPrompt }, { ToolsService }, nativeExecutor, { TokenMeter }, { BasicCompactionEngine },
  ] = await Promise.all([
    load('cordis'), load('dsh-agent'), load('dsh-agent-loop'), load('dsh-llm'),
    load('dsh-session-store'), load('dsh-session-projection'), load('dsh-session-persistence-jsonl'), load('dsh-session-data-persisted'),
    load('dsh-system-prompt'), load('dsh-tools'), load('dsh-tool-registry-native'),
    load('dsh-token-meter'), load('dsh-compaction-basic'),
  ])
  const ctx = new Context()
  const requests = []
  const summaries = []
  const handles = []
  let host
  let unrelated = ''
  let active
  const install = async (plugin, config = {}) => {
    const handle = ctx.plugin(plugin, config)
    handles.push(handle)
    await handle
  }
  const closeAgent = async () => {
    if (!active) return
    const closing = active
    active = undefined
    try {
      assert.equal(await ctx.sessions.flush(closing.agent.session), true, 'flush the real JSONL session before closing')
    } finally {
      await closing.dispose()
    }
  }
  const close = async () => {
    try {
      await closeAgent()
    } finally {
      for (const handle of handles.reverse()) await handle.dispose()
    }
  }
  const adapter = new class extends LlmAdapter {
    async *stream(request) {
      const messages = structuredClone(request.messages)
      let text = 'Local admission test reply.'
      if (request.purpose === 'compaction') {
        summaries.push(messages)
        const full = memoryMessages(messages, FULL)[0]
        const marker = full && fullMarker(full)
        assert.ok(marker, 'the real compaction request must contain an original full marker to quote')
        text = marker
      } else {
        requests.push(messages)
      }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }()
  try {
    await install(SessionStore)
    await install(persistence, { root: join(directory, 'sessions') })
    await install(PersistedSessionDataService)
    await install(SessionProjectionRegistry)
    await install(AgentRegistry)
    await install(LlmRuntime)
    await install({
      name: 'admission-capture-adapter',
      inject: ['llm'],
      apply(scope) { scope.llm.registerAdapter([provider], adapter) },
    })
    await install(SystemPrompt)
    await install({
      name: 'admission-unrelated-context',
      inject: ['systemPrompt'],
      apply(scope) {
        scope.systemPrompt.context({ name: 'unrelated-context', order: 25, text: () => unrelated })
      },
    })
    await install(ToolsService)
    await install(nativeExecutor)
    await install(AgentLoop)
    await install(TokenMeter)
    await install(BasicCompactionEngine, { auto: false })
    await install((scope) => {
      host = attachHost(scope, {
        backend,
        config: {
          injectManual: false,
          statePath: join(directory, 'access.json'),
          toolEnabled: false,
          commandEnabled: false,
        },
      })
    })
  } catch (error) {
    await close()
    throw error
  }
  const sessionId = 'aurorix-admission-runtime'
  return {
    close,
    closeAgent,
    excerpt: (messageId) => readConversationExcerpt({ sessions: ctx.sessions, sessionPersistence: ctx.sessionPersistence }, { sessionId, messageId }, signal),
    summaries,
    async start({ resume = false } = {}) {
      if (resume) await closeAgent()
      active = resume
        ? await ctx.agents.resume({ resumeSessionId: sessionId, signal })
        : await ctx.agents.create({ sessionId, signal, agentOptions: { provider, model }, meta: { cwd: directory } })
      return active.agent
    },
    async turn(text) {
      const index = requests.length
      const { agent } = active
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
      await agent.whenIdle()
      assert.equal(host.snapshot().error, '', 'temporary library snapshot built successfully')
      const end = agent.session.snapshotEvents().findLast((event) => event.type === 'turn/end')
      assert.equal(end?.data.reason.kind, 'completed', JSON.stringify(end?.data.reason))
      assert.equal(requests.length, index + 1, 'exactly one provider request per test turn')
      return requests[index]
    },
    setUnrelated(text) { unrelated = text },
    compact: () => ctx.compaction.compactNow(active.agent, signal),
  }
}

test('real AgentLoop admits memory full, delta, and rebase across compaction and JSONL restore', { skip }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'agb-admission-runtime-'))
  let runtime
  try {
    const backend = createBackend({ root: join(directory, 'library'), home: directory })
    const seed = await backend.write({ plane: 'soul', title: 'Editable admission fixture', body: BEFORE })
    assert.equal(seed.ok, true, seed.reason)
    const stable = await backend.write({ plane: 'explicit', title: 'Stable admission fixture', body: UNCHANGED })
    assert.equal(stable.ok, true, stable.reason)

    const signal = t.signal
    runtime = await setupRuntime(directory, backend, signal)
    const agent = await runtime.start()
    // Give real compaction enough history to make the checkpoint strictly smaller.
    const first = await runtime.turn('Initial turn. ' + 'A disposable conversation detail. '.repeat(240))
    const fulls = memoryMessages(first, FULL)
    assert.equal(fulls.length, 1, 'first provider request must contain one owned full')
    assert.equal(memoryMessages(first, DELTA).length, 0)
    const [full] = fulls
    assert.deepEqual(runtimeContextIds(first), [full.id], 'the full is the only runtime-context message on the first request')
    assert.ok(textOf(full).includes(BEFORE))
    assert.ok(textOf(full).includes(UNCHANGED))
    assert.equal(first.filter((message) => textOf(message).includes(BEFORE)).length, 1, 'no duplicate memory body in the system prompt')
    const firstReplyId = agent.session.snapshotEvents().findLast((event) => event.type === 'assistant/message').data.message.id
    const firstQuestion = 'Initial turn. ' + 'A disposable conversation detail. '.repeat(240)
    const firstExcerpt = { user: firstQuestion, reply: 'Local admission test reply.' }
    assert.deepEqual(await runtime.excerpt(firstReplyId), firstExcerpt, 'message save uses the actual preceding human prompt, not injected memory')
    const firstUnchanged = await runtime.turn('The library is unchanged.')
    assert.deepEqual(runtimeContextIds(firstUnchanged), [full.id], 'unchanged turn keeps the same full without adding memory')

    const record = await backend.read(seed.record.id)
    assert.equal(record.ok, true, record.reason)
    const edited = await backend.update({ id: seed.record.id, revision: record.record.revision, body: AFTER })
    assert.equal(edited.ok, true, edited.reason)
    const changed = await runtime.turn('One record was edited; no manual refresh.')
    const deltas = memoryMessages(changed, DELTA)
    assert.equal(deltas.length, 1, 'one library edit must admit one delta on the next request')
    const [delta] = deltas
    assert.deepEqual(runtimeContextIds(changed), [full.id, delta.id], 'keep the old full and append only the delta')
    assert.ok(textOf(delta).includes(AFTER), 'the adapter sees the edited body')
    assert.ok(!textOf(delta).includes(UNCHANGED), 'the delta must not resend the untouched row')
    assert.ok(!textOf(delta).includes(BEFORE), 'the delta must not resend the obsolete body')

    // Reinstall attachHost too: retained state must come from the persisted
    // request surface, not any in-process bookkeeping in the plugin.
    await runtime.closeAgent()
    assert.deepEqual(await runtime.excerpt(firstReplyId), firstExcerpt, 'a detached session reads the same exact question and reply from durable JSONL')
    await runtime.close()
    runtime = await setupRuntime(directory, backend, signal)
    const resumed = await runtime.start({ resume: true })
    assert.notStrictEqual(resumed.session, agent.session, 'JSONL resume reconstructs a new Session')
    const resumedRequest = await runtime.turn('Resume while the base and delta are still retained.')
    assert.deepEqual(runtimeContextIds(resumedRequest), [full.id, delta.id], 'restore must not reinject retained full or delta')

    const session = resumed.session
    const fullEvent = session.snapshotEvents().find((event) => event.type === 'user/message' && event.data.id === full.id)
    assert.ok(fullEvent && session.surface.nodes.includes(fullEvent.seq), 'the initial full is a live surface node before compaction')
    const result = await runtime.compact()
    assert.ok(result?.shadowedSeqs.includes(fullEvent.seq), 'real compaction must shadow the initial full')
    assert.equal(runtime.summaries.length, 1, 'real compaction used the local adapter once for its summary')
    assert.ok(runtimeContextIds(runtime.summaries[0]).includes(full.id), 'the compaction request replayed the original full')
    const compacted = session.deriveMessages()
    assert.deepEqual(runtimeContextIds(compacted), [], 'compaction removes the owned memory chain from the active surface')
    const checkpoint = compacted.find((message) => message.source?.kind === 'compact-checkpoint')
    const quoted = fullMarker(full)
    assert.ok(quoted && checkpoint && textOf(checkpoint).includes(quoted), 'the checkpoint quotes the exact full marker but is not owned memory')

    const next = await runtime.turn('First ordinary request after compaction.')
    const rebases = memoryMessages(next, FULL)
    assert.equal(rebases.length, 1, 'the first request after compaction needs one new full despite the quoted marker')
    const [rebased] = rebases
    assert.notEqual(rebased.id, full.id)
    assert.equal(memoryMessages(next, DELTA).length, 0, 'do not send an orphan delta after compaction')
    assert.ok(next.some((message) => message.id === checkpoint.id), 'the quoted checkpoint is also visible in the next request')
    assert.ok(textOf(rebased).includes(AFTER))
    assert.ok(textOf(rebased).includes(UNCHANGED))
    assert.ok(!textOf(rebased).includes(BEFORE))

    const once = await runtime.turn('Second ordinary request after compaction.')
    assert.deepEqual(runtimeContextIds(once), [rebased.id], 'rebase is admitted only once')
    await runtime.start({ resume: true })
    const restored = await runtime.turn('Resume after the new full was admitted.')
    assert.deepEqual(runtimeContextIds(restored), [rebased.id], 'restore must use the surviving full, not the shadowed one')

    runtime.setUnrelated('Updated runtime note, unrelated to memory.')
    const unrelated = await runtime.turn('Only a different context contribution changed.')
    assert.deepEqual(memoryMessages(unrelated, FULL).map((m) => m.id), [rebased.id], 'independent context updates must not resend the full')
    assert.equal(memoryMessages(unrelated, DELTA).length, 0)
    assert.ok(unrelated.some((m) => textOf(m).includes('Updated runtime note, unrelated to memory.')))
    const quiet = await runtime.turn('Both the unrelated context and memory are now unchanged.')
    assert.deepEqual(runtimeContextIds(quiet), runtimeContextIds(unrelated))

    const parse = (message) => {
      const body = message.source.sections.find((section) => section.name === 'aurorix-memory-history')?.text
      assert.ok(body)
      return JSON.parse(body.split('\n')[1])
    }
    const source = messageKey({ sessionId: 'message-fixture', messageId: 'saved-reply-fixture' })
    const saved = await backend.saveMessageMemory(source, async () => ({
      ok: true, title: 'Saved question and reply', body: '## 用户发言\n\nSAVED_USER_SENTINEL\n\n## 助手回复\n\nSAVED_REPLY_SENTINEL',
    }))
    assert.equal(saved.ok, true, saved.reason)
    const addRequest = await runtime.turn('Save a reply to memory; next request sees only the addition.')
    const add = memoryMessages(addRequest, DELTA)
    assert.equal(add.length, 1)
    const put = parse(add[0]).put.explicit
    assert.deepEqual(put.map(([, title, body]) => [title, body]), [[saved.record.title, saved.record.content]])
    const [[savedKey]] = put

    assert.equal((await backend.deleteMessageMemory(source)).ok, true)
    const deleted = await backend.read(saved.record.id)
    assert.equal(deleted.ok, false, 'message forget must permanently remove the record, not leave a restorable tombstone')
    assert.equal(deleted.code, 'not_found')
    const dropRequest = await runtime.turn('Forget the reply; next request sees only the removal.')
    const drop = memoryMessages(dropRequest, DELTA)
    assert.equal(drop.length, 2)
    assert.deepEqual(parse(drop[1]).drop.explicit, [savedKey])
    assert.ok(!textOf(drop[1]).includes('SAVED_REPLY_SENTINEL'))
    const noChange = await runtime.turn('No new memory changes.')
    assert.deepEqual(runtimeContextIds(noChange), runtimeContextIds(dropRequest))
  } finally {
    try {
      await runtime?.close()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
})

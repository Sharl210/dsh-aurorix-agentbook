import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { apply } from '../lib/index.js'
import { createBackend } from '../lib/abook.js'
import { messageKey } from '../lib/message-memory.js'

const bridgeDir = process.env.DSH_GO_NATIVE_BRIDGE
const fixtureMain = new URL('../lib/index.js', import.meta.url)
const caps = 'v=1&app=0.10.0&locale=zh-CN&surfaces=message.actions'
const pkg = 'dsh-aurorix-agentbook'
const scope = { sessionId: 'session-fixture', messageId: 'assistant-fixture' }
const user = (kind, text) => ({ type: 'user/message', data: { role: 'user', source: { kind }, content: [{ type: 'text', text }] } })
const events = [user('user', 'Earlier question'), user('user', 'Reviewed original question'), user('runtime-context', 'Unrelated model context'),
  { type: 'assistant/message', data: { message: { id: scope.messageId, content: [{ type: 'text', text: 'Reviewed assistant reply' }] } } }, user('user', 'Later unrelated question')]

const runtime = { skip: !bridgeDir && 'Set DSH_GO_NATIVE_BRIDGE to the DSH Go native bridge source directory' }

async function startBridge(t) {
  const load = (file) => import(pathToFileURL(join(bridgeDir, file)).href)
  const [{ NativeCore }, { createNativeRoutes }, { effectiveLimits }] = await Promise.all([load('core.js'), load('routes.js'), load('limits.js')])
  const dir = await mkdtemp(join(tmpdir(), 'agb-native-state-'))
  const root = join(dir, 'memory')
  const backend = createBackend({ root, home: dir })
  const abook = await backend.ensure()
  const launcher = join(dir, 'fixture-abook')
  const quoted = `'${abook.replaceAll("'", "'\\''")}'`
  // 永久删除不再走 memory delete 子进程：持锁后先 memory read 校验，再 attach list
  // 取附件清单。慢删除桩因此挂在 attach list 上（$1=attach），仍能卡住真实删除。
  await writeFile(launcher, `#!/bin/sh\nif [ "$1" = memory ] && [ -f "$0.slow-$2" ]; then\n  tries=0\n  while [ ! -f "$0.continue-$2" ]; do\n    [ "$tries" -lt 160 ] || exit 70\n    tries=$((tries+1))\n    sleep 0.05\n  done\nfi\nif [ "$1" = attach ] && [ -f "$0.slow-delete" ]; then\n  tries=0\n  while [ ! -f "$0.continue-delete" ]; do\n    [ "$tries" -lt 160 ] || exit 70\n    tries=$((tries+1))\n    sleep 0.05\n  done\nfi\nexec ${quoted} "$@"\n`, { mode: 0o700 })
  const fixtureBase = new URL('../', import.meta.url)
  const entry = { options: { name: fixtureMain.href }, parent: { tree: { ctx: { baseUrl: fixtureBase.href } } }, fiber: { uid: 7 } }
  const warnings = []
  const core = new NativeCore({ get: (name) => name === 'loader' ? { entries: () => [entry] } : undefined,
    logger: { warn(...args) { warnings.push(args) } } }, effectiveLimits({}), 'test')
  const routes = createNativeRoutes(core)
  const disposers = []
  const service = Object.assign(Object.create(core.service), {
    ctx: { fiber: { entry }, effect(fn) { const dispose = fn(); disposers.push(dispose); return dispose } },
  })
  const history = { get: (id) => id === scope.sessionId ? { snapshotEvents: () => events } : undefined }
  const services = { dshGo: service, sessions: history }
  const ctx = { ...services, inject(names, cb) { if (names.every((name) => services[name])) cb(ctx) },
    effect(fn) { const dispose = fn(); disposers.push(dispose); return dispose } }
  const start = () => apply(ctx, { root, home: dir, abookPath: launcher, injectSnapshot: false })
  const unload = () => { while (disposers.length) disposers.pop()?.() }
  start()
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://local')
    routes.handle(req, res, url.pathname, url)
  })
  server.on('upgrade', (req, socket, head) => routes.upgrade(req, socket, head))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `127.0.0.1:${server.address().port}/dsh-go/v1`
  const socket = new WebSocket(`ws://${base}/stream`)
  t.after(async () => {
    socket.close(); unload(); routes.dispose(); core.dispose(); server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  const waiting = new Map()
  const inbox = new Map()
  const next = (key) => {
    if (inbox.has(key)) { const msg = inbox.get(key); inbox.delete(key); return Promise.resolve(msg) }
    return new Promise((resolve) => waiting.set(key, resolve))
  }
  const stripTexts = new Map()
  socket.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data)
    if (msg.sub && (msg.t === 'data' || msg.t === 'patch')) {
      const text = msg.data?.text ?? msg.merge?.text
      if (typeof text === 'string') stripTexts.set(msg.sub, text)
    }
    const key = msg.pending ?? msg.t
    if (waiting.has(key)) { const resolve = waiting.get(key); waiting.delete(key); resolve(msg) }
    else inbox.set(key, msg)
  })
  await once(socket, 'open')
  socket.send(JSON.stringify({ t: 'hello', v: [1], locale: 'zh-CN' }))
  const { conn } = await next('welcome')

  const post = async (path, body) => {
    const response = await fetch(`http://${base}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    assert.equal(response.status, 200, await response.clone().text())
    return response.json()
  }
  return { base, conn, socket, next, post, warnings, dir, root, backend, launcher, unload, start, stripTexts }
}

test('Unmodified DSH Go bridge: two static memory actions, exact save and forget, durable reopen', runtime, async (t) => {
  const { base, conn, socket, next, post, warnings, dir, root, backend, launcher, unload, start, stripTexts } = await startBridge(t)
  const menu = async () => {
    const response = await fetch(`http://${base}/contributions?${caps}`)
    assert.equal(response.status, 200)
    const { plugins } = await response.json()
    return plugins.find((plugin) => plugin.pkg === pkg).contributes['message.actions'].map(({ id, label }) => [id, label])
  }
  const invoke = async (id, target = scope) => {
    // No stream ID: the actual bridge must accept both menu actions even before
    // the App finishes reconnecting its WebSocket.
    const response = await post('invoke', { v: 1, pkg, id, surface: 'message.actions', scope: target, locale: 'zh-CN', userGesture: true })
    assert.equal(response.pending, undefined, `${id} must not depend on a deferred result`)
    return response.effects.find((effect) => effect.type === 'toast')?.text
  }
  const recall = async (query) => {
    const response = await post('invoke', { v: 1, pkg, id: 'memory-home', surface: 'panel', action: 'recall',
      value: { values: { 'data.query': query } }, scope: { sessionId: scope.sessionId },
      stream: conn, locale: 'zh-CN', userGesture: true })
    const done = await next(response.pending.id)
    assert.equal(done.t, 'done', JSON.stringify(done))
    return done.effects.find(({ type }) => type === 'patch').data
  }
  assert.deepEqual((await recall('真机装apk')).hits, [])
  const fresh = await backend.write({ plane: 'explicit', title: '真机装 APK 的固定做法', body: '临时检索样本' })
  assert.ok(fresh.ok, fresh.reason)
  const panel = await recall('真机装apk')
  assert.equal(panel.query, '真机装apk')
  assert.equal(panel.hits[0]?.action.args.id, fresh.record.id)
  assert.equal(panel.searchLoose, false)

  const labels = [['mem-remember', '加入记忆'], ['mem-forget', '永久删除记忆']]
  assert.deepEqual(await menu(), labels)
  assert.equal(await invoke('mem-forget'), '这条回复还没存进记忆')
  assert.match(await invoke('mem-remember'), /已写入/)
  assert.match(await invoke('mem-remember'), /已存进记忆/)
  const before = await backend.messageMemories(messageKey(scope))
  assert.equal(before.items.length, 1)
  const [record] = before.items
  assert.equal(record.content, '## 用户发言\n\nReviewed original question\n\n## 助手回复\n\nReviewed assistant reply')
  assert.deepEqual(await menu(), labels)
  assert.equal(await invoke('mem-forget', { ...scope, sessionId: 'different-session' }), '这条回复还没存进记忆')
  assert.equal(await invoke('mem-forget', { ...scope, messageId: 'different-reply' }), '这条回复还没存进记忆')
  unload(); start()
  assert.equal((await backend.update({ id: record.id, revision: record.revision, readWhen: 'Readable hint' })).ok, true)
  const waitForStrip = async (sub, test) => {
    const signal = AbortSignal.timeout(1500)
    while (!test(stripTexts.get(sub))) await once(socket, 'message', { signal })
  }
  for (const [sub, sessionId] of [['strip-current', scope.sessionId], ['strip-other', 'different-session']]) {
    socket.send(JSON.stringify({ t: 'sub', sub, pkg, id: 'memory-strip', scope: { sessionId } }))
    await waitForStrip(sub, (text) => typeof text === 'string')
  }
  assert.equal(await invoke('mem-forget'), undefined, 'connected strip must not duplicate the result as a toast')
  await waitForStrip('strip-current', (text) => text === '已删除记忆')
  assert.equal((await backend.read(record.id)).code, 'not_found', 'editing read timing and reloading must not detach the saved reply')
  assert.notEqual(stripTexts.get('strip-other'), '已删除记忆')
  assert.equal(await invoke('mem-forget'), undefined)
  await waitForStrip('strip-current', (text) => text === '这条回复还没存进记忆')
  assert.equal(await invoke('mem-remember'), undefined)
  await waitForStrip('strip-current', (text) => /已写入/.test(text))
  const resaved = await backend.messageMemories(messageKey(scope))
  assert.equal(resaved.items.length, 1)
  assert.notEqual(resaved.items[0].id, record.id)

  // Delay the real permanent delete (its attach list step) past the direct response budget.
  await writeFile(`${launcher}.slow-delete`, '', { flag: 'wx' })
  assert.equal(await invoke('mem-forget'), undefined, 'a slow delete must not claim success or open a progress snackbar')
  assert.equal((await backend.read(resaved.items[0].id)).record.status, 'active')
  await writeFile(`${launcher}.continue-delete`, '', { flag: 'wx' })
  await waitForStrip('strip-current', (text) => text === '已删除记忆')
  assert.equal((await backend.read(resaved.items[0].id)).code, 'not_found', '永久删除后真实后端查不到，也不能恢复')

  // A slow write still acknowledges the tap immediately and keeps the result
  // for the next strip subscription, even without a deferred-result stream.
  socket.send(JSON.stringify({ t: 'unsub', sub: 'strip-current' }))
  await writeFile(`${launcher}.slow-write`, '', { flag: 'wx' })
  assert.equal(await invoke('mem-remember'), undefined)
  assert.equal((await backend.messageMemories(messageKey(scope))).items.length, 0)
  await writeFile(`${launcher}.continue-write`, '', { flag: 'wx' })
  socket.send(JSON.stringify({ t: 'sub', sub: 'strip-current', pkg, id: 'memory-strip', scope: { sessionId: scope.sessionId } }))
  await waitForStrip('strip-current', (text) => /已写入/.test(text))
  assert.equal((await backend.messageMemories(messageKey(scope))).items.length, 1)

  // Make only the temporary fixture library unavailable, without mocking the bridge or abook.
  await rename(root, join(dir, 'memory-backup'))
  await writeFile(root, 'Not a library directory.', { flag: 'wx' })
  assert.equal(await invoke('mem-forget'), undefined)
  await waitForStrip('strip-current', (text) => text === '删除失败')
  assert.equal(await invoke('mem-remember'), undefined)
  await waitForStrip('strip-current', (text) => text === '写入失败')
  assert.notEqual(stripTexts.get('strip-other'), '删除失败')
  assert.equal(warnings.length, 0, JSON.stringify(warnings))
})

test('Unmodified DSH Go bridge: plus tool → layer → page → view/edit/save/delete → original layer', runtime, async (t) => {
  const { base, conn, next, post, backend, warnings } = await startBridge(t)
  const sessionId = 'native-browser'
  const query = 'v=1&app=0.10.0&surfaces=panels,composer.tools&components=list,actions,form,select,textField,collapsible'
  for (const [locale, name] of [['zh-CN', '记忆库'], ['en-US', 'Memory']]) {
    const response = await fetch(`http://${base}/contributions?${query}&locale=${locale}`)
    assert.equal(response.status, 200)
    const { plugins } = await response.json()
    const plug = plugins.find((item) => item.pkg === pkg)
    const tool = plug.contributes['composer.tools'].find((item) => item.id === 'mem-open')
    assert.equal(tool.ready, true)
    assert.equal(tool.label, name)
    assert.equal(tool.icon, 'book')
    assert.deepEqual(tool.effect, [{ type: 'open', page: 'panel:memory-home' }])
  }
  const page = async (label, ready) => {
    const deadline = Date.now() + 9000
    do {
      const response = await fetch(`http://${base}/views/${pkg}/memory-home?${query}&locale=zh-CN&sessionId=${sessionId}`)
      assert.equal(response.status, 200, await response.clone().text())
      const result = await response.json()
      assert.deepEqual(result.issues, [])
      assert.ok(result.live)
      assert.ok(result.stats.bytes < 32768 && result.stats.nodes <= 120 && result.stats.depth <= 8)
      assert.ok(Buffer.byteLength(JSON.stringify(result.data)) < 16384)
      if (ready(result)) return result
      await wait(80) // The production bridge coalesces data events to 4 Hz.
    } while (Date.now() < deadline)
    assert.fail(`No view reached ${label}`)
  }
  const invoke = async (action, value) => {
    const response = await post('invoke', { v: 1, pkg, id: 'memory-home', surface: 'panel', action,
      value, scope: { sessionId }, stream: conn, locale: 'zh-CN', userGesture: true })
    if (!response.pending) return response.effects
    const done = await next(response.pending.id)
    assert.equal(done.t, 'done', JSON.stringify(done))
    return done.effects
  }
  const tap = ({ action }) => typeof action === 'string' ? invoke(action) : invoke(action.id, action.args)
  const button = ({ view }, id) => view.children.flatMap((node) => node.items ?? []).find((item) => item.action === id)
  const refresh = (effects) => assert.ok(effects.some((x) => x.type === 'refresh'), JSON.stringify(effects))
  for (let i = 0; i < 9; i++) {
    const written = await backend.write({ plane: 'profile', title: `临时偏好 ${i}`, body: `阅读正文 ${i}` })
    assert.ok(written.ok, written.reason)
  }
  const home = await page('home', ({ data }) => data?.total === 9)
  assert.equal(home.view.children[1].items.$, 'data.layers')
  const row = home.data.layers.find((x) => x.title === '用户画像')
  assert.equal(row.trailing, '9  ›')
  assert.ok(!home.data.vaultRows)
  refresh(await tap(row))
  const first = await page('first', ({ data }) => data?.layerRows?.length === 8)
  assert.equal(first.view.title, '用户画像')
  const effects = await tap(first.data.layerPages[0])
  assert.equal(effects.find((x) => x.type === 'patch').data.layerRows.length, 1)
  const last = await page('last', ({ data }) => data?.layerRows?.length === 1)
  const record = last.data.layerRows[0]
  const id = record.action.args.id
  refresh(await tap(record))
  const detail = await page('detail', (result) => !!button(result, 'detail-edit'))
  assert.ok(JSON.stringify(detail.view).includes(record.title))
  assert.ok(JSON.stringify(detail.view).includes(record.subtitle))
  refresh(await tap(button(detail, 'detail-edit')))
  const editor = await page('edit', ({ data }) => data?.detailEditing)
  const form = editor.view.children.find((item) => item.submit === 'detail-save')
  const edited = '改'.repeat(590) + '🧠'
  const values = Object.fromEntries(form.children.map((item) => [item.bind, item.bind.endsWith('.body') ? edited : item.value]))
  assert.ok(Buffer.byteLength(JSON.stringify({ values })) <= 4096)
  refresh(await invoke(form.submit, { values }))
  assert.equal((await backend.read(id)).record.content, edited)
  const saved = await page('saved', (result) => JSON.stringify(result.view).includes(edited) && !!button(result, 'detail-back'))
  refresh(await tap(button(saved, 'detail-back')))
  const restored = await page('restored', ({ data }) => data?.layerRows?.length === 1 && data.layerRows[0].subtitle.startsWith('改改'))
  refresh(await tap(restored.data.layerRows[0]))
  const again = await page('reopened', (result) => !!button(result, 'detail-delete'))
  refresh(await tap(button(again, 'detail-delete')))
  const confirm = await page('confirm', ({ view }) => JSON.stringify(view).includes('detail-delete-confirm'))
  assert.match(JSON.stringify(confirm.view), /永久删除这条记忆/, '原生详情确认必须说永久删除')
  assert.match(JSON.stringify(confirm.view), /库内附件也会一并删除/, '原生详情确认必须提到库内附件')
  assert.equal((await backend.read(id)).record.status, 'active')
  refresh(await tap(confirm.view.children.flatMap((node) => node.items ?? []).find((item) => item.action?.args?.confirmed)))
  assert.equal((await backend.read(id)).code, 'not_found', '面板删除是永久的，真实后端查不到')
  const remaining = await page('after delete', ({ data }) => data?.layerRows?.length === 8 && data.layerPages.length === 0)
  assert.equal(remaining.data.layer, 'profile')
  refresh(await tap(button(remaining, 'layer-back')))
  await page('updated home', ({ data }) => data?.total === 8)
  assert.deepEqual(warnings, [])
})

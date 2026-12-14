import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBackend } from '../lib/abook.js'
import { attachWeb, createWebHandler, pageHtml } from '../lib/web.js'

const PREFIX = '/aurorix'
const VALID_COOKIE = 'dsh-session=valid'

function makeBackend(overrides = {}) {
  const calls = { context: 0, list: 0, search: 0, vaultList: 0, read: 0, vaultGet: 0, write: 0, update: 0, vaultPut: 0 }
  const backend = {
    async context() { calls.context++; return { ok: true, total: 3, planes: { soul: 1, rules: 1, explicit: 1 } } },
    async list(plane, options) {
      calls.list++
      return { ok: true, items: [{ id: 'M-1', title: '默认条目', plane, preview: '正文摘要' }] }
    },
    async panelSearch(query, limit) {
      calls.search++
      return { ok: true, total: 1, items: [{ id: 'M-2', title: '<img src=x onerror=alert(1)>', plane: 'long_term', preview: '匹配正文' }] }
    },
    async vaultList() { calls.vaultList++; return { ok: true, items: [{ ident: 'demo', purpose: '测试用途', bytes: 9, body: 'must-not-escape' }] } },
    async vaultSearch() { return { ok: true, items: [{ ident: 'demo', purpose: '测试用途', bytes: 9, body: 'must-not-escape' }] } },
    async read(id) { calls.read++; return { ok: true, record: { id, title: '读取条目', plane: 'explicit', content: '正文', read_when: '测试', revision: 2 } } },
    async vaultGet(ident) { calls.vaultGet++; return { ok: true, record: { ident, purpose: '用途', body: '测试密文' } } },
    async write(value) { calls.write++; return { ok: true, record: { id: 'M-new', ...value } } },
    async update(value) { calls.update++; return { ok: true, record: { ...value, plane: 'explicit', content: value.body, read_when: value.readWhen, revision: value.revision + 1 } } },
    async vaultPut(value) { calls.vaultPut++; return { ok: true } },
    calls,
    ...overrides,
  }
  return backend
}

function makeConnection(expectedOrigin = 'http://127.0.0.1:3080') {
  const calls = []
  return {
    calls,
    requestRejection(req) {
      calls.push({ host: req.headers?.host, origin: req.headers?.origin, cookie: req.headers?.cookie })
      if (req.headers?.['sec-fetch-site'] === 'cross-site') return 403
      const origin = req.headers?.origin
      if (origin && origin !== expectedOrigin) return 403
      return req.headers?.cookie === VALID_COOKIE ? undefined : 401
    },
  }
}

function makeRequest(path, { method = 'GET', body, headers = {} } = {}) {
  const bytes = body === undefined ? Buffer.alloc(0) : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
  const req = Readable.from(bytes.length === 0 ? [] : [bytes])
  req.url = path
  req.method = method
  req.headers = {
    host: '127.0.0.1:3080',
    cookie: VALID_COOKIE,
    ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(bytes.length) }),
    ...headers,
  }
  return req
}

function makeResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) { this.statusCode = status; Object.assign(this.headers, headers); return this },
    end(value = '') { this.body = Buffer.isBuffer(value) ? value.toString('utf8') : String(value); this.ended = true },
  }
}

async function call(handler, req, peer) {
  const res = makeResponse()
  await handler(req, res, peer)
  return res
}

test('Web 未授权和跨站请求在触及记忆库前被拒', async () => {
  const backend = makeBackend()
  const connection = makeConnection()
  const handler = createWebHandler({ backend, connection })

  const page = await call(handler, makeRequest(`${PREFIX}/`, { headers: { cookie: '' } }))
  assert.equal(page.statusCode, 401)
  const api = await call(handler, makeRequest(`${PREFIX}/api/search`, { method: 'POST', body: { query: 'x' }, headers: { cookie: '', origin: 'http://evil.example' } }))
  assert.equal(api.statusCode, 403)
  assert.equal(backend.calls.context + backend.calls.search, 0, '未授权请求不能触发库读取')
  assert.match(page.headers['cache-control'], /no-store/)
})

test('WebServer 准入只接受有效 owner Peer，不拿旧接口替代已给出的 Peer', async () => {
  const backend = makeBackend()
  const handler = createWebHandler({ backend, connection: { admit() { assert.fail('宿主已完成准入，不能重复认证') } } })
  const req = () => makeRequest(`${PREFIX}/api/state`, { headers: { cookie: '' } })
  assert.equal((await call(handler, req())).statusCode, 401)
  assert.equal((await call(handler, req(), { principal: { kind: 'guest' } })).statusCode, 403)
  assert.equal((await call(handler, req(), { principal: { kind: 'owner' }, signal: AbortSignal.abort() })).statusCode, 401)
  assert.equal(backend.calls.context, 0)
  const owner = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  assert.equal((await call(handler, req(), owner)).statusCode, 200)
  assert.equal(backend.calls.context, 1)
  const mixed = createWebHandler({ backend, connection: { requestRejection() { assert.fail('非 owner Peer 不得退回旧认证') } } })
  assert.equal((await call(mixed, req(), { principal: { kind: 'guest' } })).statusCode, 403)
})

test('入口无尾斜杠时重定向到规范地址', async () => {
  const handler = createWebHandler({ backend: makeBackend(), connection: makeConnection() })
  const r = await call(handler, makeRequest(PREFIX))
  assert.equal(r.statusCode, 308)
  assert.equal(r.headers.location, `${PREFIX}/`)
})

test('页面响应有安全响应头，生成的脚本语法有效且使用绝对 API 路径', async () => {
  const html = pageHtml('zh-CN')
  assert.match(html, /fetch\('\/aurorix\/api\//)
  assert.doesNotMatch(html, /fetch\('api\//, '不能依赖页面当前 URL 是否带尾斜杠')
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1]
  assert.ok(script)
  assert.doesNotThrow(() => new Function(script))
  assert.doesNotMatch(script, /T\.(total|hits|vaultCount)\s*\(/, '格式函数不能依赖 JSON 丢失的函数字段')

  const handler = createWebHandler({ backend: makeBackend(), connection: makeConnection() })
  const response = await call(handler, makeRequest(`${PREFIX}/`))
  assert.equal(response.statusCode, 200)
  const servedHtml = response.body
  const nonce = response.headers['content-security-policy'].match(/script-src 'nonce-([^']+)'/)?.[1]
  assert.ok(nonce, '响应 CSP 应含随机 script nonce')
  assert.ok(servedHtml.includes(`<script nonce="${nonce}">`), 'HTML 脚本 nonce 必须与 CSP 相同')
  assert.ok(servedHtml.includes(`<style nonce="${nonce}">`), 'HTML 样式 nonce 必须与 CSP 相同')
  assert.doesNotMatch(servedHtml, /<script(?! nonce=)/, '不能有无 nonce 的 inline script')
  assert.doesNotMatch(servedHtml, /\sstyle=/, '页面不能使用 inline style 属性')
  // 独立地址仍兼容同源旧入口，但不能被任意站点框走。
  assert.equal(response.headers['x-frame-options'], 'SAMEORIGIN')
  assert.match(response.headers['content-security-policy'], /frame-ancestors 'self'/, 'CSP 要放行同源 iframe')
  assert.doesNotMatch(response.headers['content-security-policy'], /frame-ancestors \*/, '不能放行任意来源')
  assert.equal(response.headers['cache-control'], 'no-store')
})


test('Web state 返回真实计数和记录；后端失败不能伪装成空库', async () => {
  const backend = makeBackend()
  const handler = createWebHandler({ backend, connection: makeConnection() })
  const ok = await call(handler, makeRequest(`${PREFIX}/api/state`))
  assert.equal(ok.statusCode, 200)
  const data = JSON.parse(ok.body)
  assert.equal(data.total, 3)
  assert.equal(data.hits[0].id, 'M-1')

  const failed = createWebHandler({
    backend: makeBackend({ async context() { return { ok: false, reason: 'context broken' } } }),
    connection: makeConnection(),
  })
  const err = await call(failed, makeRequest(`${PREFIX}/api/state`))
  assert.equal(err.statusCode, 200)
  assert.equal(JSON.parse(err.body).total, undefined)
  assert.match(JSON.parse(err.body).statsError, /context broken/)
})

test('Web search 返回命中和总数，查询失败显示错误而非零命中', async () => {
  const backend = makeBackend()
  const handler = createWebHandler({ backend, connection: makeConnection() })
  const good = await call(handler, makeRequest(`${PREFIX}/api/search`, { method: 'POST', body: { query: '检索词' } }))
  assert.equal(good.statusCode, 200)
  const data = JSON.parse(good.body)
  assert.equal(data.ok, true)
  assert.equal(data.searchTotal, 1)
  assert.equal(data.hits[0].title, '<img src=x onerror=alert(1)>')

  const failed = createWebHandler({
    backend: makeBackend({ async panelSearch() { return { ok: false, reason: 'abook search failed' } } }),
    connection: makeConnection(),
  })
  const err = await call(failed, makeRequest(`${PREFIX}/api/search`, { method: 'POST', body: { query: 'x' } }))
  assert.equal(err.statusCode, 502)
  assert.match(JSON.parse(err.body).reason, /search failed/)
})

test('Web search 限制 query 类型和长度，错误请求不访问后端', async () => {
  const backend = makeBackend()
  const handler = createWebHandler({ backend, connection: makeConnection() })
  const badType = await call(handler, makeRequest(`${PREFIX}/api/search`, { method: 'POST', body: { query: 3 } }))
  assert.equal(badType.statusCode, 400)
  const long = await call(handler, makeRequest(`${PREFIX}/api/search`, { method: 'POST', body: { query: 'x'.repeat(121) } }))
  assert.equal(long.statusCode, 400)
  assert.equal(backend.calls.search, 0)
})

test('Web API 拒绝非 JSON、无效 JSON 和超大请求体', async () => {
  const handler = createWebHandler({ backend: makeBackend(), connection: makeConnection() })
  const type = await call(handler, makeRequest(`${PREFIX}/api/search`, { method: 'POST', body: '{}', headers: { 'content-type': 'text/plain' } }))
  assert.equal(type.statusCode, 415)
  const malformed = await call(handler, makeRequest(`${PREFIX}/api/search`, { method: 'POST', body: '{' }))
  assert.equal(malformed.statusCode, 400)
  const huge = await call(handler, makeRequest(`${PREFIX}/api/search`, { method: 'POST', body: undefined, headers: { 'content-type': 'application/json', 'content-length': String(1024 * 1024 + 1) } }))
  assert.equal(huge.statusCode, 413)
})

test('Web vault 列表不回传明文，查询失败为显式错误', async () => {
  const backend = makeBackend()
  const handler = createWebHandler({ backend, connection: makeConnection() })
  const r = await call(handler, makeRequest(`${PREFIX}/api/vault-list`, { method: 'POST', body: { query: 'demo' } }))
  assert.equal(r.statusCode, 200)
  assert.equal(r.body.includes('must-not-escape'), false)
  assert.deepEqual(JSON.parse(r.body).items.map((x) => x.ident), ['demo'])

  const failed = createWebHandler({ backend: makeBackend({ async vaultList() { return { ok: false, reason: 'vault unavailable: synthetic secret' } } }), connection: makeConnection() })
  const err = await call(failed, makeRequest(`${PREFIX}/api/vault-list`, { method: 'POST', body: {} }))
  assert.equal(err.statusCode, 502)
  assert.equal(JSON.parse(err.body).code, 'vault_unavailable')
  assert.doesNotMatch(err.body, /synthetic secret/)
  const partial = await call(failed, makeRequest(`${PREFIX}/api/state?summary=1`))
  assert.equal(JSON.parse(partial.body).vaultCountError, true)
  assert.doesNotMatch(partial.body, /synthetic secret/)
})

test('Web 写入拒绝非法平面与超长正文，成功才调 backend', async () => {
  const backend = makeBackend()
  const handler = createWebHandler({ backend, connection: makeConnection() })
  const invalidPlane = await call(handler, makeRequest(`${PREFIX}/api/write`, { method: 'POST', body: { plane: '../vault', title: 'x', body: 'x' } }))
  assert.equal(invalidPlane.statusCode, 400)
  const oversize = await call(handler, makeRequest(`${PREFIX}/api/write`, { method: 'POST', body: { plane: 'explicit', title: 'x', body: 'x'.repeat(200_001) } }))
  assert.equal(oversize.statusCode, 400)
  // 长记录不能被拦：库里真实存在七千多字的正文。
  assert.equal(backend.calls.write, 0, '被拒的请求不该碰后端')
  // 长记录不能被拦：库里真实存在七千多字的正文。
  const long = await call(handler, makeRequest(`${PREFIX}/api/write`, { method: 'POST', body: { plane: 'explicit', title: '长正文', body: 'x'.repeat(9000) } }))
  assert.equal(long.statusCode, 200, '长正文应写入成功')
  const valid = await call(handler, makeRequest(`${PREFIX}/api/write`, { method: 'POST', body: { plane: 'explicit', title: 'ok', body: 'text' } }))
  assert.equal(valid.statusCode, 200)
  assert.equal(JSON.parse(valid.body).record.id, 'M-new')
  assert.equal(backend.calls.write, 2, '两次有效写入都应到达后端')
})

test('Web 编辑提交版本号并将冲突清楚返回', async () => {
  const backend = makeBackend()
  const handler = createWebHandler({ backend, connection: makeConnection() })
  const success = await call(handler, makeRequest(`${PREFIX}/api/save`, { method: 'POST', body: { id: 'M-1', title: 'new', body: 'body', readWhen: 'when', revision: 2 } }))
  assert.equal(success.statusCode, 200)
  assert.equal(backend.calls.update, 1)
  assert.equal(JSON.parse(success.body).detail.revision, 3)

  const conflict = createWebHandler({ backend: makeBackend({ async update() { return { ok: false, reason: 'revision conflict' } } }), connection: makeConnection() })
  const failed = await call(conflict, makeRequest(`${PREFIX}/api/save`, { method: 'POST', body: { id: 'M-1', title: 'new', body: 'body', readWhen: '', revision: 2 } }))
  assert.equal(failed.statusCode, 409)
  assert.match(JSON.parse(failed.body).reason, /revision conflict/)
})

test('Web 页面搜索交互实际调用 /aurorix/api/search 并转义不可信标题', async () => {
  const html = pageHtml('zh-CN')
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1]
  assert.ok(script)
  const elements = new Map()
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, {
      id, value: '', textContent: '', innerHTML: '', style: {}, handlers: {},
      classList: { add() {}, remove() {} },
      addEventListener(type, fn) { this.handlers[type] = fn },
      querySelectorAll() { return [] },
    })
    return elements.get(id)
  }
  const document = { getElementById: element }
  const calls = []
  const fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options })
    const pathname = new URL(String(url), 'http://127.0.0.1:3080').pathname
    const data = pathname.endsWith('/state')
      ? { planes: { explicit: 1 }, total: 1, hits: [{ id: 'M-1', title: '初始', plane: 'long_term', preview: '初始摘要' }] }
      : pathname.endsWith('/vault-list')
        ? { items: [] }
        : pathname.endsWith('/search')
          ? { ok: true, planes: { explicit: 1 }, total: 1, searchTotal: 1, hits: [{ id: 'M-XSS', title: '<img src=x onerror=alert(1)>', plane: 'long_term', preview: '命中' }] }
          : { ok: false, reason: 'unknown endpoint' }
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  new Function('document', 'fetch', 'alert', script)(document, fetch, () => {})
  await new Promise((resolve) => setImmediate(resolve))
  element('q').value = 'needle'
  await element('go').onclick()
  const searchCall = calls.find((x) => x.url.endsWith('/aurorix/api/search'))
  assert.ok(searchCall, `搜索 API URL 必须正确，实际: ${calls.map((x) => x.url).join(', ')}`)
  assert.equal(JSON.parse(searchCall.options.body).query, 'needle')
  assert.match(element('results').innerHTML, /&lt;img/)
  assert.doesNotMatch(element('results').innerHTML, /<img src=x/)
})

test('Web 页面：空结果显示「没有匹配」，接口失败显示错误而不是零命中', async () => {
  const html = pageHtml('zh-CN')
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1]
  const run = async (searchResponse) => {
    const elements = new Map()
    const element = (id) => {
      if (!elements.has(id)) elements.set(id, {
        id, value: '', textContent: '', innerHTML: '', style: {}, handlers: {},
        classList: { add() {}, remove() {} },
        addEventListener(type, fn) { this.handlers[type] = fn },
        querySelectorAll() { return [] },
      })
      return elements.get(id)
    }
    const fetch = async (url) => {
      const pathname = new URL(String(url), 'http://127.0.0.1').pathname
      const data = pathname.endsWith('/state') ? { planes: {}, total: 1, hits: [] }
        : pathname.endsWith('/vault-list') ? { items: [] }
        : searchResponse
      return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    new Function('document', 'fetch', 'alert', script)({ getElementById: element }, fetch, () => {})
    await new Promise((r) => setImmediate(r))
    element('q').value = 'needle'
    await element('go').onclick()
    return element('results').innerHTML
  }

  const empty = await run({ ok: true, planes: {}, total: 1, searchTotal: 0, hits: [] })
  assert.match(empty, /没有匹配的记忆/, '空结果要说没匹配')

  // 后端失败时页面收到 502，必须显示错误，不能伪装成零命中
  const errorHtml = await run({ ok: false, reason: '后端挂了' }).catch?.(() => '')
  const html2 = pageHtml('zh-CN')
  const script2 = html2.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1]
  const elements = new Map()
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, {
      id, value: '', textContent: '', innerHTML: '', style: {}, handlers: {},
      classList: { add() {}, remove() {} },
      addEventListener(type, fn) { this.handlers[type] = fn },
      querySelectorAll() { return [] },
    })
    return elements.get(id)
  }
  const failing = async (url) => {
    const pathname = new URL(String(url), 'http://127.0.0.1').pathname
    if (pathname.endsWith('/search')) return new Response(JSON.stringify({ ok: false, reason: '后端挂了' }), { status: 502, headers: { 'content-type': 'application/json' } })
    if (pathname.endsWith('/vault-list')) return new Response(JSON.stringify({ items: [] }), { status: 200 })
    return new Response(JSON.stringify({ planes: {}, total: 1, hits: [] }), { status: 200 })
  }
  new Function('document', 'fetch', 'alert', script2)({ getElementById: element }, failing, () => {})
  await new Promise((r) => setImmediate(r))
  element('q').value = 'needle'
  await element('go').onclick()
  assert.match(element('results').innerHTML, /检索失败/, '接口失败要显示错误')
  assert.match(element('results').innerHTML, /后端挂了/, '错误里要带后端给的原因')
  assert.doesNotMatch(element('results').innerHTML, /没有匹配的记忆/, '失败不能被说成零命中')
  void errorHtml
})


async function startHttp(t, backend, injectInfo) {
  let handler
  const server = createServer((req, res) => handler(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise((resolve) => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  const origin = `http://127.0.0.1:${server.address().port}`
  const connection = makeConnection(origin)
  // 测试只提供服务注册边界；HTTP 走插件 attachWeb 实际注册的处理器。
  attachWeb({ inject(services, mount) {
    assert.deepEqual(services, ['webServer', 'connection'])
    const dispose = mount({ connection, effect: fn => fn(), webServer: { register(route) {
      assert.deepEqual([route.kind, route.path, route.auth], ['prefix', PREFIX, 'required'])
      handler = route.handler
      return () => { handler = undefined }
    } } })
    t.after(dispose)
  } }, { backend, injectInfo })
  const request = (path, { method = 'GET', body, headers = {} } = {}) => fetch(origin + PREFIX + path, {
    method,
    headers: {
      cookie: VALID_COOKIE,
      ...(method === 'GET' ? {} : { 'content-type': 'application/json', origin }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const api = async (action, body, expected = 200) => {
    const r = await request('/api/' + action, { method: 'POST', body })
    const data = await r.json()
    assert.equal(r.status, expected, data.reason)
    return data
  }
  return { api, request }
}

async function temporaryBackend(t) {
  const root = await mkdtemp(join(tmpdir(), 'agb-web-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const backend = createBackend({ root, home: join(root, '.dsh'), autoInstall: false })
  assert.equal(backend.root, root)
  const before = await backend.context()
  assert.equal(before.ok, true, before.reason)
  assert.equal(before.total, 0, '只有确认空白临时库后才允许写入')
  return backend
}

test('HTTP 与真实 abook：临时库搜索、空结果、详情编辑及回读', async (t) => {
  const backend = await temporaryBackend(t)
  const { api, request } = await startHttp(t, backend)
  const anon = await request('/api/state', { headers: { cookie: '' } })
  assert.equal(anon.status, 401)
  await anon.text()
  const { record } = await api('write', { plane: 'explicit', title: 'HTTP 集成测试', body: '定位字词', readWhen: '验收' })
  assert.ok(record.id)
  const recordFile = join(backend.root, 'planes', 'explicit', 'records', `${record.id}.json`)
  const before = JSON.parse(await readFile(recordFile, 'utf8'))
  await writeFile(recordFile, JSON.stringify(Object.fromEntries(Object.entries(before).reverse()), null, 2) + '\n')
  const found = await api('search', { query: '定位字词' })
  assert.equal(found.searchTotal, 1)
  assert.equal(found.hits[0].id, record.id)
  assert.deepEqual((await api('search', { query: '不存在的替代词' })).hits, [])
  const { detail } = await api('detail', { id: record.id, kind: 'memory' })
  assert.equal(detail.body, '定位字词')
  await api('save', { id: record.id, title: '新标题', readWhen: '另一个时机', revision: detail.revision }, 400)
  const longBody = '完整长正文。'.repeat(500)
  await api('save', { id: record.id, title: '新标题', body: longBody, readWhen: '另一个时机', revision: detail.revision })
  const reread = await api('detail', { id: record.id, kind: 'memory' })
  assert.equal(reread.detail.title, '新标题')
  assert.equal(reread.detail.body, longBody)
  assert.equal(reread.detail.readWhen, '另一个时机')
})

test('HTTP 删除路由要求 POST、会话、同源与有效版本；保险箱错误不暴露明文', async (t) => {
  const attempts = []
  const backend = makeBackend({
    async deleteMemory(value) { attempts.push(value); return { ok: false, code: 'conflict' } },
    async vaultDelete(value) {
      attempts.push(value)
      if (value.ident === 'missing') return { ok: false, code: 'not_found', reason: 'synthetic-secret' }
      if (value.ident === 'unsupported') return { ok: false, code: 'unsupported', reason: 'synthetic-secret' }
      if (value.ident === 'error') throw new Error('synthetic-secret')
      return { ok: false, reason: 'synthetic-secret' }
    },
  })
  const { api, request } = await startHttp(t, backend)
  for (const [action, valid, invalid] of [
    ['delete', { id: 'M-1', revision: 3 }, [{ id: '--help', revision: 3 }, { id: 'a/b', revision: 3 }, { id: 'M-1' }, { id: 'M-1', revision: '3' }, { id: 'M-1', revision: 0 }]],
    ['vault-delete', { ident: 'sample', expectedVersion: 'Opaque+/=' }, [{ ident: '../sample', expectedVersion: 'v' }, { ident: 'sample' }, { ident: 'sample', expectedVersion: {} }, { ident: 'sample', expectedVersion: '' }]],
  ]) {
    const path = '/api/' + action
    const get = await request(path)
    assert.equal(get.status, 405)
    assert.equal(get.headers.get('allow'), 'POST')
    await get.text()
    for (const [headers, status] of [[{ cookie: '' }, 401], [{ origin: 'https://example.invalid' }, 403], [{ 'sec-fetch-site': 'cross-site' }, 403], [{ 'content-type': 'text/plain' }, 415]]) {
      const response = await request(path, { method: 'POST', body: valid, headers })
      assert.equal(response.status, status)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      await response.text()
    }
    for (const value of invalid) await api(action, value, 400)
  }
  assert.deepEqual(attempts, [], '拒绝的请求不能触及删除后端')
  assert.equal((await api('delete', { id: 'M-1', revision: 3 }, 409)).code, 'conflict')
  const failure = await api('vault-delete', { ident: 'sample', expectedVersion: 'Opaque+/=', body: 'ignored' }, 409)
  assert.doesNotMatch(JSON.stringify(failure), /synthetic-secret/)
  assert.deepEqual(attempts, [{ id: 'M-1', revision: 3 }, { ident: 'sample', expectedVersion: 'Opaque+/=' }])
  for (const [ident, status] of [['missing', 404], ['unsupported', 503], ['error', 500]]) {
    assert.doesNotMatch(JSON.stringify(await api('vault-delete', { ident, expectedVersion: 'Opaque+/=' }, status)), /synthetic-secret/)
  }
})

async function mountHttpPage(request, lang = 'en') {
  const page = await request('/?lang=' + lang)
  assert.equal(page.status, 200)
  const html = await page.text()
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1]
  assert.ok(script)
  const elements = new Map(), calls = [], pending = []
  const element = (id) => {
    if (elements.has(id)) return elements.get(id)
    const classes = new Set(), el = {
      value: '', disabled: false, focused: false, innerHTML: '', text: '', children: [],
      get textContent() { return this.text },
      set textContent(value) { this.text = String(value); this.innerHTML = ''; this.children = [] },
      appendChild(node) { this.children.push(node) },
      classList: {
        add: (value) => classes.add(value),
        remove: (value) => classes.delete(value),
        contains: (value) => classes.has(value),
        toggle: (value, force) => force ? classes.add(value) : classes.delete(value),
      },
      addEventListener(name, fn) { this['on' + name] = fn },
      focus() { this.focused = true },
      replaceChildren() { this.textContent = '' },
      querySelectorAll() {
        this.rows = [...this.innerHTML.matchAll(/class="item" data-(i|v)="(\d+)"/g)].map(([, key, index]) => ({ dataset: { [key]: index } }))
        return this.rows
      },
    }
    elements.set(id, el)
    return el
  }
  const fetchPage = (url, options) => {
    const path = url.slice(PREFIX.length)
    const body = options.body === undefined ? undefined : JSON.parse(options.body)
    calls.push({ path, body })
    const response = request(path, { method: options.method, body }).then(async (r) => new Response(await r.text(), { status: r.status }))
    pending.push(response)
    return response
  }
  new Function('document', 'fetch', 'alert', script)({ getElementById: element, createElement: () => ({}) }, fetchPage, assert.fail)
  await Promise.all(pending)
  await new Promise((resolve) => setImmediate(resolve))
  return { calls, element }
}

test('Web 同源弹层模块：会话准入、主题与双语；首页只取数量', async (t) => {
  const backend = makeBackend()
  const { request } = await startHttp(t, backend)
  const anonymous = await request('/panel.js', { headers: { cookie: '' } })
  assert.equal(anonymous.status, 401)
  await anonymous.text()
  for (const [lang, title] of [['zh-CN', '记忆库'], ['en', 'Memory']]) {
    const response = await request(`/panel.js?lang=${lang}`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /javascript/)
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const source = await response.text()
    assert.ok(source.includes(title))
    assert.match(source, /var\(--dsw-alias-bg-layer-2\)/)
    assert.doesNotMatch(source, /must-not-escape|测试用途|默认条目|prefers-color-scheme/)
    const module = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
    assert.equal(typeof module.mount, 'function')
  }
  const summary = await (await request('/api/state?summary=1')).json()
  assert.equal(summary.total, 3)
  assert.equal(summary.vaultCount, 1)
  assert.doesNotMatch(JSON.stringify(summary), /demo|must-not-escape|测试用途|默认条目|hits/)
  assert.equal(backend.calls.list + backend.calls.read + backend.calls.vaultGet, 0)
})

test('Web 平面列表严格限定平面、分页与字段，不允许跨平面数据', async (t) => {
  const backend = makeBackend()
  const { request, api } = await startHttp(t, backend)
  const wrongMethod = await request('/api/list')
  assert.equal(wrongMethod.status, 405)
  await wrongMethod.text()
  for (const value of [{ plane: 'vault' }, { plane: 'unknown' }, { plane: [] }, { full: true }, { limit: '2' },
    { limit: 0 }, { limit: 101 }, { offset: -1 }, { offset: 1.2 }, { offset: Number.MAX_SAFE_INTEGER }]) {
    await api('list', { plane: 'soul', ...value }, 400)
  }
  for (const value of [{ limit: 101 }, { offset: -1 }]) await api('vault-list', value, 400)
  assert.equal(backend.calls.list + backend.calls.vaultList, 0)
  backend.list = async () => ({ ok: true, total: 1, items: [{ id: 'M-1', plane: 'explicit', title: 'other' }] })
  await api('list', { plane: 'soul' }, 502)
  backend.list = async (plane, options) => {
    assert.deepEqual(options, { limit: 1, offset: 0, full: false })
    return { ok: true, total: 1, items: [{ id: 'M-1', plane, title: 'ok', content: 'hidden', read_when: 'hidden', revision: 1 }] }
  }
  assert.deepEqual((await api('list', { plane: 'rules', limit: 1 })).items, [{ id: 'M-1', plane: 'rules', title: 'ok', preview: '' }])
})

test('Web 页面脚本 + HTTP + 临时 abook：六个平面各自进入、编辑、回读、返回和删除', async (t) => {
  const backend = await temporaryBackend(t)
  const { api, request } = await startHttp(t, backend)
  const { calls, element: el } = await mountHttpPage(request)
  assert.deepEqual(calls.map(x => x.path), ['/api/state?summary=1'])
  for (const plane of ['soul','rules','profile','explicit','long_term','episodic']) {
    const title = `fixture-${plane}`, body = 'isolated body', readWhen = 'fixture condition'
    el('wp').value = plane; el('wt').value = title; el('wb').value = body; el('wr').value = readWhen
    await el('wsave').onclick()
    assert.equal(el('werr').textContent, '', plane)
    assert.equal(el(`count-${plane}`).textContent, '1', plane)
    await el(`plane-${plane}`).onclick()
    assert.deepEqual(calls.at(-1), { path: '/api/list', body: { plane, limit: 20, offset: 0 } })
    assert.equal(el('results').rows.length, 1)
    assert.ok(el('results').innerHTML.includes(title))
    await el('results').rows[0].onclick()
    const { id } = calls.at(-1).body
    const { detail } = await api('detail', { kind: 'memory', id })
    assert.deepEqual([detail.plane, el('dt').textContent, el('db').textContent], [plane, title, body])
    el('dedit').onclick()
    assert.deepEqual([el('et').value, el('er').value, el('eb').value], [title, readWhen, body])
    const next = { id, revision: detail.revision, title: `changed ${title}`, body: 'edited body', readWhen: 'changed time' }
    el('et').value = next.title; el('er').value = next.readWhen; el('eb').value = next.body
    await el('dsave').onclick()
    assert.equal(el('derr').textContent, '', plane)
    assert.deepEqual(calls.filter(x => x.path === '/api/save').at(-1).body, next)
    const { detail: saved } = await api('detail', { kind: 'memory', id })
    assert.ok(saved.revision > detail.revision)
    assert.deepEqual([saved.body, saved.title, saved.readWhen], [next.body, next.title, next.readWhen])
    assert.equal(el('db').textContent, next.body)
    await el('back').onclick()
    assert.equal(el('db').textContent, '')
    assert.ok(el('results').innerHTML.includes(next.title))
    await el('results').rows[0].onclick()
    await el('ddelete').onclick()
    assert.deepEqual(calls.filter(x => x.path === '/api/delete').at(-1).body, { id, plane, revision: saved.revision })
    assert.equal(el('detail').hidden, true)
    assert.match(el('results').innerHTML, /No memories here yet/)
    await api('detail', { kind: 'memory', id }, 404)
    assert.equal((await api('list', { plane })).total, 0)
    await el('back').onclick()
    assert.equal(el('home').hidden, false)
    assert.equal(el(`count-${plane}`).textContent, '0', plane)
  }
})

test('Web 平面滚页：首尾不重复，删除末页唯一记录后返回上一页', async (t) => {
  const backend = await temporaryBackend(t)
  const { api, request } = await startHttp(t, backend)
  const plane = 'episodic'
  for (let i = 0; i < 21; ++i) await api('write', { plane, title: `fixture-page-${i}`, body: 'fixture' })
  const a = await api('list', { plane }), b = await api('list', { plane, offset: 20 })
  assert.deepEqual([a.total, a.items.length, b.offset, b.items.length], [21, 20, 20, 1])
  assert.equal(new Set([...a.items, ...b.items].map(x => x.id)).size, 21)
  const { calls, element: el } = await mountHttpPage(request)
  await el('plane-episodic').onclick()
  await el('search-pages').children[0].onclick()
  assert.equal(el('results').rows.length, 1)
  await el('results').rows[0].onclick()
  assert.equal(calls.at(-1).body.id, b.items[0].id)
  await el('ddelete').onclick()
  assert.deepEqual(calls.filter(x => x.path === '/api/list').map(x => x.body.offset), [0,20,20,0])
  assert.equal(el('results').rows.length, 20)
  assert.equal(el('search-pages').children.length, 0)
  assert.equal(el('count-episodic').textContent, '20')
})

test('Web 页面走 HTTP 和真实后端：七平面翻页与凭据详情、正文专搜', async (t) => {
  const backend = await temporaryBackend(t)
  const { api, request } = await startHttp(t, backend)
  const query = '双端核验 APK'
  const ident = 'web-panel-fixture'
  const value = 'synthetic-web-credential-body'
  await api('vault-save', { ident, purpose: query, body: value })
  const fixtures = [
    ['soul', query, 'other', 'later'], ['profile', 'profile fixture', query, 'later'],
    ['explicit', 'explicit fixture', 'other', query], ['rules', query, 'rule', 'later'],
    ['long_term', 'long fixture', query, 'later'], ['episodic', 'episode fixture', 'other', query],
    ...Array.from({ length: 15 }, (_, i) => ['episodic', `event ${i}`, query, 'later']),
  ]
  for (const [plane, title, body, readWhen] of fixtures) await api('write', { plane, title, body, readWhen })
  const page = await api('search', { query: '双端核验ＡＰＫ' })
  assert.equal(page.searchTotal, 22)
  assert.deepEqual([page.hits[0].kind, page.hits[0].id], ['vault', ident])
  assert.deepEqual(new Set(page.hits.slice(1, 4).map((r) => r.plane)), new Set(['soul', 'profile', 'explicit']))
  const page2 = await api('search', { query: '双端核验ＡＰＫ', offset: 20 })
  const allHits = [...page.hits, ...page2.hits]
  assert.deepEqual(new Set(allHits.slice(4).map((r) => r.plane)), new Set(['rules', 'long_term', 'episodic']))
  assert.doesNotMatch(JSON.stringify(page), /synthetic-web-credential-body/)
  const { element: el, calls } = await mountHttpPage(request)
  el('q').value = '双端核验apk'
  await el('go').onclick()
  assert.equal(el('results').rows.length, 20)
  await el('results').rows[0].onclick()
  assert.deepEqual(calls.at(-1).body, { id: ident, kind: 'vault' })
  assert.equal(el('db').textContent, value)
  el('back').onclick()
  await el('search-pages').children[0].onclick()
  assert.equal(calls.at(-1).body.offset, 20)
  assert.equal(el('results').rows.length, 2)
  const partial = await api('search', { query: '双端核验 APK 缺失上下文' })
  assert.ok(partial.hits.some((hit) => hit.id === ident), 'missing one context keyword must not erase an existing partial match')
  assert.doesNotMatch(JSON.stringify(partial), /synthetic-web-credential-body/)
  assert.deepEqual((await api('search', { query: value })).hits, [])
  await el('back').onclick()
  await el('plane-vault').onclick()
  el('vq').value = value
  await el('vgo').onclick()
  assert.equal(el('vlist').rows.length, 1)
  assert.match(el('vlist').innerHTML, /web-panel-fixture/)
  assert.doesNotMatch(el('vlist').innerHTML, /synthetic-web-credential-body/)
})

test('Web 本机注入：打开才读摘要，点击才读全文；拒绝未授权读取', async (t) => {
  let reads = 0
  const text = '完整快照 <img src=x onerror=alert(1)>\n' + '记录。'.repeat(14_000)
  let info = { enabled: true, text, bytes: Buffer.byteLength(text), stats: { resident: 2, index: 3, folded: 1 } }
  const { request } = await startHttp(t, makeBackend(), () => { reads++; return info })
  const zh = await request('/')
  assert.match(await zh.text(), /<summary>本机注入<\/summary>/)
  for (const endpoint of ['/api/injection', '/api/injection-text']) {
    for (const [headers, code] of [[{ cookie: '' }, 401], [{ 'sec-fetch-site': 'cross-site' }, 403]]) {
      const response = await request(endpoint, { headers })
      assert.equal(response.status, code)
      assert.doesNotMatch(await response.text(), /完整快照/)
    }
  }
  assert.equal(reads, 0)
  const { element, calls } = await mountHttpPage(request)
  assert.equal(reads, 0, 'collapsed panel must not load any snapshot')
  const panel = element('inject-panel')
  panel.open = true
  await panel.ontoggle()
  assert.equal(reads, 1)
  assert.match(element('inject-note').textContent, /KB/)
  assert.equal(element('inject-detail').disabled, false)
  assert.deepEqual(calls.filter(({ path }) => path.includes('injection')).map(({ path }) => path), ['/api/injection?lang=en'])
  await element('inject-detail').onclick()
  assert.equal(element('inject-text').textContent, text)
  assert.equal(element('inject-text').innerHTML, '', 'snapshot is displayed as text, not HTML')
  const response = await request('/api/injection-text')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal((await response.json()).text, text)
  panel.open = false
  await panel.ontoggle()
  assert.equal(element('inject-text').textContent, '')

  info = { ...info, enabled: false }
  const off = await request('/api/injection-text')
  assert.equal(off.status, 404)
  assert.doesNotMatch(await off.text(), /完整快照/)
  info = { ...info, enabled: true, error: 'internal failure path' }
  const failed = await request('/api/injection')
  assert.deepEqual(await failed.json(), { note: '读不到注入快照', stats: '', hasText: false })
})

test('Web 面板重新提交同一查询，立即找到另一入口新写入的中英混排标题', async (t) => {
  const backend = await temporaryBackend(t)
  const { request } = await startHttp(t, backend)
  const { element } = await mountHttpPage(request)
  element('q').value = '真机装apk'
  await element('go').onclick()
  assert.match(element('results').innerHTML, /No matching memories/)

  const fresh = await backend.write({ plane: 'explicit', title: '真机装 APK 的固定做法', body: '临时检索样本' })
  assert.ok(fresh.ok, fresh.reason)
  const singleTerm = await backend.write({ plane: 'long_term', title: 'APK 其他记录', body: '不应因单个词就混入原查询' })
  assert.ok(singleTerm.ok, singleTerm.reason)
  for (const query of ['真机装apk', '真机装ＡＰＫ']) {
    element('q').value = query
    await element('go').onclick()
    assert.match(element('results').innerHTML, /真机装 APK 的固定做法/)
    assert.doesNotMatch(element('results').innerHTML, /APK 其他记录/)
  }
})

test('HTTP 与临时 abook：编辑冲突保留草稿且不覆盖他人版本', async (t) => {
  const backend = await temporaryBackend(t)
  const { api, request } = await startHttp(t, backend)
  const { record } = await api('write', { plane: 'explicit', title: 'fixture', body: 'before' })
  const { element: el, calls } = await mountHttpPage(request)
  await el('plane-explicit').onclick()
  await el('results').rows[0].onclick()
  el('dedit').onclick()
  el('eb').value = 'unsaved draft'
  const { id, revision } = record
  await api('save', { id, revision, title: 'changed', readWhen: '', body: 'another editor' })
  await el('dsave').onclick()
  assert.equal(calls.at(-1).body.revision, revision)
  assert.equal(el('eb').value, 'unsaved draft')
  assert.equal(el('de').hidden, false)
  assert.match(el('derr').textContent, /changed|冲突/)
  assert.equal((await api('detail', { kind: 'memory', id })).detail.body, 'another editor')
})

test('Web 双语校验：新建和编辑拒绝用途首尾换行、正文末尾空白，不改写原值', async (t) => {
  const backend = await temporaryBackend(t)
  const { api, request } = await startHttp(t, backend)
  const ident = 'fixture-vault-validation'
  const cases = [
    ['\nfixture', 'draft', /不能换行/, /one line/],
    ['fixture\r\n', 'draft', /不能换行/, /one line/],
    ['fix\rture', 'draft', /不能换行/, /one line/],
    ['fixture', 'draft\u0085', /空白结尾/, /trailing whitespace/],
    ['fixture', 'draft\uFEFF', /空白结尾/, /trailing whitespace/],
    ['fixture', 'draft\n', /空白结尾/, /trailing whitespace/],
  ]
  for (const edit of [false, true]) {
    const original = edit ? (await api('vault-save', { ident, purpose: 'fixture', body: 'original', expectedVersion: null })).detail : null
    for (const lang of ['zh-CN', 'en']) {
      const { element: el, calls } = await mountHttpPage(request, lang)
      await el('plane-vault').onclick()
      if (edit) {
        el('vq').value = ident
        await el('vgo').onclick()
        await el('vlist').rows[0].onclick()
        el('dedit').onclick()
        assert.match(el('de').innerHTML, /<textarea id="ep"/)
      } else {
        assert.match(pageHtml(lang), /<textarea id="vp"/)
        el('vi').value = ident
      }
      for (const [purpose, body, zh, en] of cases) {
        const message = lang === 'en' ? en : zh
        el(edit ? 'ep' : 'vp').value = purpose
        el(edit ? 'eb' : 'vb').value = body
        await el(edit ? 'dsave' : 'vsave').onclick()
        assert.match(el(edit ? 'derr' : 'verr').textContent, message)
        assert.equal(el(edit ? 'ep' : 'vp').value, purpose)
        assert.equal(el(edit ? 'eb' : 'vb').value, body)
        assert.equal(calls.some(x => x.path.startsWith('/api/vault-save')), false)
        const result = await api('vault-save?lang=' + lang, { ident, purpose, body, expectedVersion: original?.version ?? null }, 400)
        assert.equal(result.code, 'invalid')
        assert.match(result.reason, message)
        assert.doesNotMatch(JSON.stringify(result), /draft|fixture/)
      }
    }
    if (edit) assert.deepEqual((await api('detail', { kind: 'vault', id: ident })).detail, original)
    else await api('detail', { kind: 'vault', id: ident }, 404)
  }
})

test('HTTP 与临时 abook：凭据新建防重名、分页面只显示元数据、编辑携带原版本', async (t) => {
  const backend = await temporaryBackend(t)
  const { api, request } = await startHttp(t, backend)
  const { element: el, calls } = await mountHttpPage(request)
  await el('plane-vault').onclick()
  const ident = 'fixture-safe-saves', purpose = 'synthetic-purpose', body = 'isolated-credential-content'
  el('vi').value = ident; el('vp').value = purpose; el('vb').value = body
  await el('vsave').onclick()
  assert.equal(el('verr').textContent, '')
  assert.equal(el('vb').value, '')
  assert.equal(calls.find(x => x.path === '/api/vault-save').body.expectedVersion, null)
  const initial = (await api('detail', { kind: 'vault', id: ident })).detail
  for (const version of [undefined, null, 'outdated']) {
    const error = await api('vault-save', { ident, purpose, body: 'must not overwrite', expectedVersion: version }, 409)
    assert.equal(error.code, 'conflict')
    assert.doesNotMatch(JSON.stringify(error), /isolated-credential-content|must not overwrite/)
  }
  await api('vault-save', { ident, purpose, body, expectedVersion: {} }, 400)
  await api('vault-save', { ident: 'fixture-second', purpose, body, expectedVersion: null })
  const first = await api('vault-list', { limit: 1 }), second = await api('vault-list', { limit: 1, offset: 1 })
  assert.ok(first.total >= 2)
  assert.equal(first.items.length, 1)
  assert.equal(second.items.length, 1)
  assert.notEqual(first.items[0].ident, second.items[0].ident)
  assert.doesNotMatch(JSON.stringify([first, second]), /isolated-credential-content|version|"body"/)
  el('vq').value = ident
  await el('vgo').onclick()
  await el('vlist').rows[0].onclick()
  assert.equal(el('db').textContent, body)
  el('dedit').onclick()
  el('eb').value = 'edited fixture'; el('ep').value = 'edited purpose'
  await el('dsave').onclick()
  assert.equal(el('derr').textContent, '')
  assert.equal(calls.filter(x => x.path === '/api/vault-save').at(-1).body.expectedVersion, initial.version)
  assert.equal(el('db').textContent, 'edited fixture')
  const saved = (await api('detail', { kind: 'vault', id: ident })).detail
  assert.equal(saved.body, 'edited fixture')
  assert.notEqual(saved.version, initial.version)
  el('dedit').onclick()
  el('eb').value = 'stale draft'
  await api('vault-save', { ident, purpose, body: 'parallel change', expectedVersion: saved.version })
  await el('dsave').onclick()
  assert.match(el('derr').textContent, /changed/)
  assert.equal(el('eb').value, 'stale draft')
  assert.equal((await api('detail', { kind: 'vault', id: ident })).detail.body, 'parallel change')
})

test('HTTP 页面：无版本的详情不可删除，重新打开后才能发送带版本的请求', async (t) => {
  let version, vaultLists = 0
  const { request } = await startHttp(t, makeBackend({
    async vaultGet(ident) { return { ok: true, record: { ident, purpose: 'fixture', body: 'synthetic-only', version } } },
    async vaultList() {
      if (++vaultLists > 2) return { ok: false, reason: 'refresh unavailable' }
      return { ok: true, items: [{ ident: 'demo', purpose: 'fixture' }] }
    },
    async vaultDelete() { return { ok: true } },
  }))
  const { calls, element: el } = await mountHttpPage(request)
  await el('plane-vault').onclick()
  await el('vlist').rows[0].onclick()
  assert.equal(el('db').textContent, 'synthetic-only')
  assert.equal(el('ddelete').disabled, true)
  el('ddelete').onclick()
  await el('dremove').onclick()
  assert.equal(calls.some(({ path }) => path === '/api/vault-delete'), false)
  version = 'Opaque+/='
  el('back').onclick()
  await el('vlist').rows[0].onclick()
  el('ddelete').onclick()
  await el('dremove').onclick()
  assert.equal(el('db').textContent, '')
  assert.equal(el('detail').classList.contains('on'), false)
  assert.match(el('vlist').innerHTML, /Vault unavailable/)
  assert.doesNotMatch(el('vlist').innerHTML, /demo|synthetic-only/, '刷新失败不能继续展示陈旧的列表')
  assert.equal(el('list-retry').hidden, false)
  assert.deepEqual(calls.find(({ path }) => path === '/api/vault-delete').body, { ident: 'demo', expectedVersion: version })
})

test('HTTP 与真实 abook：记忆详情一键永久删除、冲突不删、重复点击只发一笔与删除后的检索重读', async (t) => {
  const backend = await temporaryBackend(t)
  const { api, request } = await startHttp(t, backend)
  const { record } = await api('write', { plane: 'long_term', title: 'memorydeletefixturetarget', body: 'isolated entry' })
  const { record: other } = await api('write', { plane: 'long_term', title: 'memorydeletefixturekeep', body: 'isolated neighbor' })
  const { calls, element: el } = await mountHttpPage(request)
  el('q').value = 'memorydeletefixturetarget'
  await el('go').onclick()
  await el('results').rows[0].onclick()
  assert.equal(el('dt').textContent, record.title)
  assert.equal(el('ddelete').disabled, false)
  assert.equal(el('dconfirm').classList.contains('hidden'), true, '普通记忆详情默认没有确认页')
  const { detail } = await api('detail', { kind: 'memory', id: record.id })
  // 点一次就发永久删除，不弹确认，也不走任何软删 / 备份。
  await el('ddelete').onclick()
  assert.equal(el('dconfirm').classList.contains('hidden'), true, '普通记忆点击删除后也不能出现确认页')
  assert.deepEqual(calls.find(({ path }) => path === '/api/delete').body, { id: record.id, plane: detail.plane, revision: detail.revision })
  await api('detail', { kind: 'memory', id: record.id }, 404)
  assert.equal(el('detail').classList.contains('on'), false)
  assert.equal(el('total').textContent, '1')

  // 重新造一条，别处先改过：旧版本点删除被拒，记录仍是新内容。
  const { record: second } = await api('write', { plane: 'long_term', title: 'memorydeletefixturetarget', body: 'second entry' })
  await api('search', { query: 'memorydeletefixturetarget' })
  await el('go').onclick()
  await el('results').rows[0].onclick()
  const { detail: secondDetail } = await api('detail', { kind: 'memory', id: second.id })
  await api('save', { id: second.id, revision: secondDetail.revision, title: second.title, body: 'changed', readWhen: '' })
  await el('ddelete').onclick()
  assert.equal(el('detail').classList.contains('on'), true)
  assert.match(el('derr').textContent, /changed|conflict|冲突/i)
  assert.equal(el('ddelete').disabled, true, '冲突后的旧详情不能再删')
  assert.deepEqual(calls.filter(({ path }) => path === '/api/delete').at(-1).body, { id: second.id, plane: secondDetail.plane, revision: secondDetail.revision })
  assert.equal((await api('detail', { kind: 'memory', id: second.id })).detail.body, 'changed')
  el('back').onclick()

  // 重开当前版本，连点两次删除：只发一笔请求，第二下在第一笔进行中被挡住。
  await el('results').rows[0].onclick()
  el('q').value = 'unsubmitted text'
  const before = calls.filter(({ path }) => path === '/api/delete').length
  const deleting = el('ddelete').onclick()
  assert.equal(el('ddelete').disabled, true)
  await el('ddelete').onclick()
  await deleting
  assert.equal(calls.filter(({ path }) => path === '/api/delete').length, before + 1, '连点只能多出成功这一笔')
  assert.equal(el('detail').classList.contains('on'), false)
  assert.equal(el('db').textContent, '')
  assert.equal(el('total').textContent, '1')
  assert.match(el('results').innerHTML, /No matching memories/)
  assert.deepEqual(calls.at(-1), { path: '/api/search', body: { query: 'memorydeletefixturetarget' } })
  await api('detail', { kind: 'memory', id: second.id }, 404)
  assert.equal((await backend.read(second.id)).code, 'not_found', '网页端删除同样是永久的，真实后端读不回来')
  assert.ok(!(await backend.search(second.title, 5)).items.some((item) => item.id === second.id), '删除后搜索不到原记录')
  assert.deepEqual((await backend.raw(['memory', 'restore', '--id', second.id, '--expect-revision', '3', '--json'])).ok, false, '永久删除不提供恢复')
  assert.equal((await api('detail', { kind: 'memory', id: other.id })).detail.body, 'isolated neighbor')
})

test('HTTP 与真实 abook：保险箱详情传递不透明版本，冲突不删，删除后列表与详情重读', async (t) => {
  const backend = await temporaryBackend(t)
  const { api, request } = await startHttp(t, backend)
  const ident = 'web-delete-credential-fixture'
  const other = 'web-delete-neighbor-fixture'
  assert.deepEqual((await api('vault-list', {})).items, [], '保险箱也必须为空白临时库')
  const first = await api('vault-save', { ident, purpose: 'filter-target', body: 'synthetic-first' })
  await api('vault-save', { ident: other, purpose: 'other record', body: 'synthetic-neighbor' })
  assert.equal(typeof first.detail.version, 'string')
  assert.notEqual(first.detail.version, '')
  const listing = await api('vault-list', {})
  assert.doesNotMatch(JSON.stringify(listing), /synthetic-|"version"/)
  assert.ok(listing.items.some((row) => row.ident === ident))
  // abook may add a registry entry itself; compare the actual pre-delete metadata.
  const remaining = listing.items.filter((row) => row.ident !== ident).map((row) => row.ident).sort()
  assert.ok(remaining.includes(other))
  const { calls, element: el } = await mountHttpPage(request)
  await el('plane-vault').onclick()
  el('vq').value = 'filter-target'
  await el('vgo').onclick()
  await el('vlist').rows[0].onclick()
  assert.equal(el('dt').textContent, ident)
  const changed = await api('vault-save', { ident, purpose: 'filter-target', body: 'synthetic-replacement', expectedVersion: first.detail.version })
  assert.notEqual(changed.detail.version, first.detail.version)
  el('ddelete').onclick()
  assert.match(el('dconfirmtext').textContent, /Permanently delete this credential/)
  await el('dremove').onclick()
  assert.equal(el('detail').classList.contains('on'), true)
  assert.match(el('derr').textContent, /changed/)
  assert.deepEqual(calls.find(({ path }) => path === '/api/vault-delete').body, { ident, expectedVersion: first.detail.version })
  assert.equal((await api('detail', { kind: 'vault', id: ident })).detail.body, 'synthetic-replacement')
  el('back').onclick()
  await el('vlist').rows[0].onclick()
  el('vq').value = 'unsubmitted filter'
  el('ddelete').onclick()
  await el('dremove').onclick()
  assert.equal(el('detail').classList.contains('on'), false)
  assert.equal(el('db').textContent, '')
  assert.equal(el('vcount').textContent, '0 records')
  assert.match(el('vlist').innerHTML, /No matching credentials/)
  assert.doesNotMatch(el('vlist').innerHTML, /web-delete-credential-fixture|web-delete-neighbor-fixture/)
  assert.deepEqual(calls.filter(({ path }) => path === '/api/vault-delete').at(-1).body, { ident, expectedVersion: changed.detail.version })
  assert.equal(calls.at(-1).path, '/api/vault-list')
  await api('detail', { kind: 'vault', id: ident }, 404)
  assert.deepEqual((await api('vault-list', {})).items.map((row) => row.ident).sort(), remaining)
  assert.equal((await api('detail', { kind: 'vault', id: other })).detail.body, 'synthetic-neighbor')
})

test('旧短标识不会被误读成选项；网页核对平面后才删除', async (t) => {
  const backend = await temporaryBackend(t)
  const { api } = await startHttp(t, backend)
  const id = '-ABC_DEF1234', plane = 'rules'
  await writeFile(join(backend.root, 'planes', plane, 'records', 'legacy.md'),
    `[CANONICAL_MEMORY]\nID=${id}\nTITLE=Legacy\n[/CANONICAL_MEMORY]\n[MEMORY_BODY]\nTest\n[/MEMORY_BODY]\n`, { flag: 'wx' })
  assert.equal((await api('list', { plane })).items[0].id, id)
  const { detail } = await api('detail', { kind: 'memory', id })
  const { revision } = detail
  assert.equal((await api('delete', { id, revision, plane: 'explicit' }, 409)).code, 'conflict')
  assert.equal((await backend.read(id)).record.plane, plane)
  assert.ok((await api('delete', { id, revision, plane })).ok)
  assert.equal((await backend.read(id)).code, 'not_found')
})

test('Web 详情拒绝选项式与穿越式的记录标识，不把参数透给 abook', async () => {
  const backend = makeBackend()
  const handler = createWebHandler({ backend, connection: makeConnection() })
  for (const id of ['--help', '../../vault/x', '/etc/passwd', 'a/b', '-x']) {
    const memory = await call(handler, makeRequest(`${PREFIX}/api/detail`, { method: 'POST', body: { id, kind: 'memory' } }))
    assert.equal(memory.statusCode, 400, `${id} 应被拒`)
    const vault = await call(handler, makeRequest(`${PREFIX}/api/detail`, { method: 'POST', body: { id, kind: 'vault' } }))
    assert.equal(vault.statusCode, 400, `${id}（保险箱）应被拒`)
  }
  const save = await call(handler, makeRequest(`${PREFIX}/api/vault-save`, { method: 'POST', body: { ident: 'a/b', purpose: 'x', body: 'y' } }))
  assert.equal(save.statusCode, 400, '保险箱标识不能带路径分隔符')
  assert.equal(backend.calls.vaultGet, 0, '被拒的请求不该碰后端')
  assert.equal(backend.calls.vaultPut, 0)
})

test('Web search returns paging and incomplete vault status', async () => {
  const backend = makeBackend({
    async panelSearch(query, limit, offset) {
      assert.deepEqual([query, limit, offset], ['panel-page', 20, 20])
      return { ok: true, total: 41, limit, offset, vault_available: true, vault_skipped: 1,
        items: [{ kind: 'memory', id: 'M-1', title: 't', plane: 'long_term', preview: 'p' }] }
    },
  })
  const handler = createWebHandler({ backend, connection: makeConnection() })
  const r = await call(handler, makeRequest(`${PREFIX}/api/search`, { method: 'POST', body: { query: 'panel-page', offset: 20 } }))
  assert.equal(r.statusCode, 200)
  const { searchTotal, offset, limit, incomplete } = JSON.parse(r.body)
  assert.deepEqual({ searchTotal, offset, limit, incomplete }, { searchTotal: 41, offset: 20, limit: 20, incomplete: true })
})

test('Web 首屏：七条可点设置行、数量与箭头，没有大数字卡片或静态表格', async () => {
  const { pageHtml } = await import('../lib/web.js')
  const html = pageHtml('zh-CN')
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1]

  // 两个大数字各占一整行是首屏最铺张的一段：合并成一个 stat 块
  assert.doesNotMatch(html, /rowline/, '两个大数字行应合并')
  assert.equal((html.match(/class="stat"/g) || []).length, 1, '只留一个主数字块')

  const elements = new Map()
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, {
      id, value: '', textContent: '', innerHTML: '', style: {}, handlers: {},
      classList: { add() {}, remove() {} },
      addEventListener(type, fn) { this.handlers[type] = fn },
      querySelectorAll() { return [] },
    })
    return elements.get(id)
  }
  const fetchStub = async (url) => {
    const pathname = new URL(String(url), 'http://127.0.0.1').pathname
    const data = pathname.endsWith('/state')
      ? { planes: { soul:7, rules:88, profile:6, explicit:25, long_term:329, episodic:106 }, total: 561, hasCredentialPlane: true, vaultCount: 42 }
      : pathname.endsWith('/vault-list') ? { items: [] } : {}
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  new Function('document', 'fetch', 'alert', script)({ getElementById: element }, fetchStub, () => {})
  await new Promise((r) => setImmediate(r))

  const rows = [...html.matchAll(/<button class="row" id="plane-([^"]+)"[^>]*>([\s\S]*?)<\/button>/g)]
  assert.equal(rows.length, 7)
  assert.doesNotMatch(html, /<table|class="big"/)
  const counts = { soul:7, rules:88, profile:6, explicit:25, long_term:329, episodic:106, vault:42 }
  for (const [, key, row] of rows) {
    assert.match(row, /class="chev"/)
    assert.equal(element('count-' + key).textContent, String(counts[key]))
    assert.equal(typeof element('plane-' + key).onclick, 'function')
  }
  // 平面数从独占一行改成说明文字
  assert.match(element('planeCount').textContent, /7 个平面/, '平面数应作为说明文字与总数同排')
  assert.equal(String(element('total').textContent), '561', '总数字仍在')
})

test('顶栏入口走宿主槽位，不再往 index.html 注入脚本', async () => {
  const { readFileSync } = await import('node:fs')
  const client = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const web = readFileSync(new URL('../lib/web.js', import.meta.url), 'utf8')

  // 宿主为插件提供了 conversation.session.header.utilities —— 分享按钮就挂在同一个槽里。
  // 用槽位注册，位置由宿主决定；按几何坐标猜锚点已经删掉了。
  assert.match(client, /conversation\.session\.header\.utilities/, '要注册到宿主的顶栏槽位')
  assert.match(client, /ctx\.slots\.inject\(/, '先声明槽位归属')
  assert.match(client, /ctx\.slots\.register\(/, '再注册组件')
  assert.match(client, /order:\s*20/, '排在分享按钮（order 30）前面，落在它左手边')

  // 旧的 DOM 注入路径必须清干净：留着会有两个按钮
  assert.doesNotMatch(web, /floatButtonScript/, '不再生成注入脚本')
  assert.doesNotMatch(web, /webserver\/index-inject/, '不再监听 index 注入事件')
  assert.doesNotMatch(client, /getBoundingClientRect/, '不再靠几何位置找锚点')
  assert.doesNotMatch(client, /cloneNode/, '不再克隆宿主按钮')

  // 宿主＋菜单与顶栏同开一个 React 弹层，不能抢原有 /memory 回执命令。
  assert.match(client, /shell\.overlay/)
  assert.match(client, /commandUi\.register\(/)
  assert.match(client, /name: 'agentbook'/)
  assert.doesNotMatch(client, /name: 'memory'|iframe|document\.body|require\(['"]@deepseek-ai/)
  assert.match(client, /import\('\/aurorix\/panel\.js/)
  assert.match(client, /showModal\(\)/)
  assert.match(client, /Escape/, '要能按 Esc 关掉')
})

test('顶栏入口只用宿主真实存在的令牌，不写死主题色', async () => {
  const { readFileSync } = await import('node:fs')
  const client = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

  // --dsl-alias-* 在宿主里不存在：写错不会报错，只会静默落到硬编码浅色，
  // 浅色主题下就成了白底白字。宿主主题插件定义的是 --dsw-alias-*。
  assert.doesNotMatch(client, /--dsl-alias-/, '--dsl-alias-* 在宿主里不存在')
  assert.match(client, /--dsw-alias-label-primary/, '文字色用宿主真实的 label-primary')
  assert.match(client, /--dsw-alias-bg-layer-2/, '面板底色用 bg-layer-2')
  assert.match(client, /--dsw-radius-panel/, '圆角用宿主的 radius-panel')

  // 拿不到令牌时跟随宿主，而不是跟随某个硬编码颜色
  assert.match(client, /var\(--dsw-alias-label-primary,\s*inherit\)/, '文字色要继承宿主')
  assert.doesNotMatch(client, /#e9efee/i, '不要写死近白色文字')
  assert.doesNotMatch(client, /#0d1110/i, '不要写死深色底')
})

test('packages 声明了浏览器侧入口，宿主才会加载 lib/client.js', async () => {
  const { readFileSync } = await import('node:fs')
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

  // 没有 exports["./client"] + dsh.client，宿主根本不会把这个模块送到浏览器，
  // 槽位注册代码写了也不会执行——这正是之前入口一直不出现的结构性原因。
  assert.equal(pkg.exports?.['./client']?.default, './lib/client.js', 'exports 要指向客户端入口')
  assert.equal(pkg.dsh?.client?.platform, 'web', 'dsh.client.platform 必填')
  assert.ok(Array.isArray(pkg.dsh.client.inject), 'dsh.client.inject 要声明依赖的客户端包')
})

test('exports 必须同时暴露包根与清单：只写 ./client 会让宿主整个跳过', async () => {
  const { readFileSync } = await import('node:fs')
  const { createRequire } = await import('node:module')
  const dir = new URL('..', import.meta.url)
  const pkg = JSON.parse(readFileSync(new URL('package.json', dir), 'utf8'))

  // 宿主 locatePkgJson 先解析包根拿到模块 URL，再往上找最近的 package.json。
  // exports 只留 ./client 时，两处都返回 ERR_PACKAGE_PATH_NOT_EXPORTED，
  // 合成器把这个包当成"没有客户端入口"直接跳过——bundle 路由 404，预载清单里也没有它。
  assert.ok(pkg.exports?.['.'], '要暴露包根')
  assert.ok(pkg.exports?.['./package.json'], '要暴露 package.json')
  assert.ok(pkg.exports?.['./client'], '要暴露客户端入口')

  // 三个子路径都得能真解析出来，否则等于没写
  const req = createRequire(new URL('probe.js', dir))
  for (const [spec, tail] of [['dsh-aurorix-agentbook', 'lib/index.js'], ['dsh-aurorix-agentbook/package.json', 'package.json'], ['dsh-aurorix-agentbook/client', 'lib/client.js']]) {
    const hit = req.resolve(spec)
    assert.ok(hit.endsWith(tail), `${spec} 应解析到 ${tail}，实际 ${hit}`)
  }
})

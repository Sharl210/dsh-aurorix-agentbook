import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBackend } from '../lib/abook.js'
import { createWebHandler, pageHtml } from '../lib/web.js'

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
    async search(query, limit) {
      calls.search++
      return { ok: true, total: 1, items: [{ id: 'M-2', title: '<img src=x onerror=alert(1)>', plane: 'long_term', preview: '匹配正文' }] }
    },
    async vaultList() { calls.vaultList++; return { ok: true, items: [{ ident: 'demo', purpose: '测试用途', bytes: 9, body: 'must-not-escape' }] } },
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

function makeConnection() {
  const calls = []
  return {
    calls,
    requestRejection(req) {
      calls.push({ host: req.headers?.host, origin: req.headers?.origin, cookie: req.headers?.cookie })
      if (req.headers?.['sec-fetch-site'] === 'cross-site') return 403
      const origin = req.headers?.origin
      if (origin && origin !== 'http://127.0.0.1:3080') return 403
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

async function call(handler, req) {
  const res = makeResponse()
  await handler(req, res)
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
  // 面板要用同源 iframe 装进宿主页面，所以页面自身允许被同源框；
  // 但不能被任意站点框走——framing 只放行 self。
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
    backend: makeBackend({ async search() { return { ok: false, reason: 'abook search failed' } } }),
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

  const failed = createWebHandler({ backend: makeBackend({ async vaultList() { return { ok: false, reason: 'vault unavailable' } } }), connection: makeConnection() })
  const err = await call(failed, makeRequest(`${PREFIX}/api/vault-list`, { method: 'POST', body: {} }))
  assert.equal(err.statusCode, 502)
  assert.match(JSON.parse(err.body).reason, /vault unavailable/)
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


test('HTTP 与真实 abook：临时库搜索、空结果、详情编辑及回读', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'agb-web-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const backend = createBackend({ root, autoInstall: false })
  const before = await backend.context()
  assert.equal(before.ok, true, before.reason)
  assert.equal(before.total, 0, '只有确认空白临时库后才允许写入')
  const handler = createWebHandler({ backend, connection: makeConnection() })
  const server = createServer((req, res) => handler(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const origin = `http://127.0.0.1:${server.address().port}`
  const anon = await fetch(origin + PREFIX + '/api/state')
  assert.equal(anon.status, 401)
  await anon.text()
  const api = async (action, body, expected = 200) => {
    const r = await fetch(origin + PREFIX + '/api/' + action, {
      method: 'POST', headers: { cookie: VALID_COOKIE, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await r.json()
    assert.equal(r.status, expected, data.reason)
    return data
  }
  const { record } = await api('write', { plane: 'explicit', title: 'HTTP 集成测试', body: '定位字词', readWhen: '验收' })
  assert.ok(record.id)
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

test('Web search 透传 searchLoose，页面据此注明放宽口径', async () => {
  // 后端说这轮补过 OR：接口要把标志带出去，页面要写出来
  const backend = makeBackend({
    async search() { return { ok: true, total: 40, loose: true, items: [{ id: 'M-1', title: 't', plane: 'long_term', preview: 'p' }] } },
  })
  const handler = createWebHandler({ backend, connection: makeConnection() })
  const r = await call(handler, makeRequest(`${PREFIX}/api/search`, { method: 'POST', body: { query: 'npm staged 占位' } }))
  assert.equal(r.statusCode, 200)
  const body = JSON.parse(r.body)
  assert.equal(body.searchLoose, true, '接口必须带出 searchLoose')
  assert.equal(body.searchTotal, 40)

  // 没补 OR 时不带这个标志
  const strict = makeBackend()
  const h2 = createWebHandler({ backend: strict, connection: makeConnection() })
  const r2 = await call(h2, makeRequest(`${PREFIX}/api/search`, { method: 'POST', body: { query: '记忆' } }))
  assert.equal(JSON.parse(r2.body).searchLoose, false)

  // 页面脚本里要读这个字段
  const html = pageHtml('zh-CN')
  assert.match(html, /s\.searchLoose === true/, '页面要读 searchLoose')
  assert.match(html, /任意一词|任一词/, '页面要说明这是放宽后的口径')
})

test('Web 首屏密度：平面两列并排、只留一个主数字', async () => {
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
      ? { planes: { soul:7, rules:88, profile:6, explicit:25, long_term:329, episodic:106 }, total: 561, hasCredentialPlane: true, hits: [] }
      : pathname.endsWith('/vault-list') ? { items: [] } : {}
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  new Function('document', 'fetch', 'alert', script)({ getElementById: element }, fetchStub, () => {})
  await new Promise((r) => setImmediate(r))

  const table = element('ptable').innerHTML
  // 6 个普通平面 + 1 个凭据平面 = 7 项，两列并排后 4 行
  assert.equal((table.match(/<tr>/g) || []).length, 4, `平面表应压到 4 行，实际：${table}`)
  assert.match(table, /class="pn"/, '应为两列并排的单元格')
  // 信息不许丢：七个平面都要在
  for (const name of ['自身原则', '硬规则', '用户画像', '明确要点', '长期事实', '事件记录', '凭据库']) {
    assert.match(table, new RegExp(name), `平面 ${name} 不能因为并排而丢失`)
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

  // 面板仍是同一个页面：宿主槽位只负责入口，内容走 iframe
  assert.match(client, /src:\s*PANEL_PATH/, '面板用 iframe 装载 /aurorix/')
  assert.match(client, /PANEL_PATH\s*=\s*"\/aurorix\/"/, '指向插件自己的页面')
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

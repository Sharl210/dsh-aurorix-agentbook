// 记忆库后端：只管一件事——把 abook 当成一个子进程调起来，拿回结构化结果。
// 不用 shell，不拼字符串；正文走 stdin，避免任何引号或换行被当成参数。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { ensureBackend, ensureLibrary, installedPath } from './backend.js'
import { join } from 'node:path'

const TIMEOUT_MS = 20_000
const MAX_OUTPUT = 8 * 1024 * 1024

/** 找 abook：先看环境变量（测试与自定路径），再按库根与 PATH 顺序找。 */
export function locate() {
  const explicit = process.env.ABOOK_BIN
  if (typeof explicit === 'string' && explicit !== '') {
    // 显式指定时只认它：找不到就是没有，不悄悄回落到别的二进制。
    try {
      return existsSync(explicit) ? explicit : undefined
    } catch {
      return undefined
    }
  }
  const candidates = [join(homedir(), 'AgentsBook', 'abook')]
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if (dir !== '') candidates.push(join(dir, 'abook'))
  }
  for (const path of candidates) {
    try {
      if (existsSync(path)) return path
    } catch {}
  }
  return undefined
}

/**
 * 跑一条 abook 命令。`input` 写进 stdin（正文用）。
 * 返回 { ok, code, json, stdout, stderr }；ok 只表示退出码为 0。
 */
function run(bin, args, input, timeoutMs = TIMEOUT_MS) {
  return new Promise((resolve) => {
    let child
    try { child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] }) }
    catch (error) {
      resolve({ ok: false, code: 'spawn', stdout: '', stderr: String(error.message), json: undefined })
      return
    }
    const out = []
    const err = []
    let bytes = 0
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      finish({ ok: false, code: 'timeout', stdout: '', stderr: `abook ${Math.round(timeoutMs / 1000)} 秒没有返回`, json: undefined })
    }, timeoutMs)

    const collect = (target) => (chunk) => {
      if (settled) return
      bytes += chunk.length
      if (bytes > MAX_OUTPUT) {
        try { child.kill('SIGKILL') } catch {}
        finish({ ok: false, code: 'too-large', stdout: '', stderr: '输出超过 8 MB', json: undefined })
        return
      }
      target.push(chunk)
    }
    child.stdout.on('data', collect(out))
    child.stderr.on('data', collect(err))
    // 子进程提前退出时 stdin 可能报 EPIPE；以退出码和 stderr 为准。
    child.stdin.on('error', () => {})
    child.on('error', (error) => finish({ ok: false, code: 'spawn', stdout: '', stderr: String(error?.message ?? error), json: undefined }))
    child.on('close', (code) => {
      if (settled) return
      const stdout = Buffer.concat(out).toString('utf8')
      const stderr = Buffer.concat(err).toString('utf8')
      let json
      if (stdout.trim() !== '') {
        try { json = JSON.parse(stdout) } catch {}
      }
      finish({ ok: code === 0, code, stdout, stderr, json })
    })

    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}

/** 六个平面的名字与顺序，和 abook 的口径一致。 */
export const PLANES = ['soul', 'rules', 'profile', 'explicit', 'long_term', 'episodic']

export const PLANE_LABELS = {
  soul: { zh: '自身原则', en: 'Soul' },
  rules: { zh: '硬规则', en: 'Rules' },
  profile: { zh: '用户画像', en: 'Profile' },
  explicit: { zh: '明确要点', en: 'Explicit' },
  long_term: { zh: '长期事实', en: 'Long term' },
  episodic: { zh: '事件记录', en: 'Episodic' },
}

/**
 * 保险箱系命令（`abook vault ...`）把结果包一层信封再返回：
 * `{ ok, exit, changed, output: [一行行 JSON 文本] }`。
 * 六平面命令（`abook memory ...`）直接给原始对象。这里只按形状判断，不按命令名猜。
 */
function unwrap(json) {
  if (json === null || typeof json !== 'object') return json
  if (!Array.isArray(json.output)) return json
  const text = json.output.join('\n').trim()
  if (text === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** 失败原因：优先用 abook 自己的 error.message，其次 stderr 第一行，最后退码。 */
function reasonOf(r) {
  const j = r.json
  if (j !== null && typeof j === 'object' && j.error !== null && typeof j.error === 'object' && typeof j.error.message === 'string') {
    return j.error.message
  }
  const line = String(r.stderr ?? '').trim().split('\n')[0]
  return line === '' ? `退出码 ${r.code}` : line
}

const text = (value) => (typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value))

/** 检索词拆项：空格/逗号都算分隔，中文不加空格时保持整句。 */
function splitTerms(query) {
  return String(query ?? '')
    .split(/[\s,，、]+/)
    .map((x) => x.trim())
    .filter((x) => x !== '' && x.length <= 40)
}

/** 词面里可能有正则元字符（如 `dsh-aurorix-agentbook`、`v1.6.0`），转义后再拼 OR。 */
function escapeRegex(word) {
  return String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\|/g, '\\|')
}

export function createBackend(options = {}) {
  const explicit = typeof options === 'string' ? options : (options.configured ?? options.bin ?? '')
  const root = typeof options === 'object' && typeof options.root === 'string' && options.root !== ''
    ? options.root
    : join(homedir(), 'AgentsBook')
  const home = typeof options === 'object' ? options.home : undefined
  const version = typeof options === 'object' ? options.version : undefined
  const autoInstall = typeof options === 'object' ? options.autoInstall : undefined

  // 二进制可能还没装：先认显式配置与老路径，都没有就等第一次调用时下载安装。
  let bin = explicit !== '' ? explicit : undefined
  let installing

  // 优先级：显式配置 > 插件自己装的 > 老路径兼容 > 下载安装。
  // 插件自己的排前面，这样升级插件不会被动用上一个不相干的 abook。
  function ensureBin() {
    if (typeof bin === 'string' && bin !== '' && existsSync(bin)) return Promise.resolve(bin)
    if (installing !== undefined) return installing
    installing = (async () => {
      if (explicit !== '') return (bin = (await ensureBackend({ configured: explicit })).bin)
      const own = installedPath(home)
      if (existsSync(own)) return (bin = own)
      const legacy = locate()
      if (legacy !== undefined) return (bin = legacy)
      const r = await ensureBackend({ configured: '', home, version, autoInstall })
      return (bin = r.bin)
    })().finally(() => { installing = undefined })
    return installing
  }

  // 每次调用都带上 --root：库根显式固定，不依赖引擎进程的 cwd 或环境变量。
  // 库骨架只检查一次：装了插件但本机没有库时，这里把它建出来。
  let libReady
  function ensureLib() {
    if (libReady === undefined) libReady = Promise.resolve(ensureLibrary(root))
    return libReady
  }

  async function call(args, input) {
    let b
    try {
      b = await ensureBin()
      await ensureLib()
    } catch (err) {
      // 后端装不上不该让整个插件崩：返回一条可读的失败，界面层照常显示提示。
      return { ok: false, code: err?.code ?? 'backend-unavailable', stdout: '', stderr: err?.message ?? String(err), json: undefined }
    }
    return run(b, root === '' ? args : [...args, '--root', root], input)
  }

  return {
    get bin() {
      return bin
    },
    get root() {
      return root
    },
    ensure: ensureBin,

    /** 各平面条数与总数；credentials=vault 表示凭据平面由独立保险箱承载。 */
    async context() {
      const r = await call(['memory', 'context', '--json'])
      if (!r.ok || r.json === undefined) return { ok: false, reason: reasonOf(r) }
      const planes = r.json.planes ?? {}
      return { ok: true, total: Number(r.json.total) || 0, planes, hasCredentialPlane: r.json.credentials === 'vault' }
    },

    /**
     * 检索：返回命中列表。查询回空是正常结果，不是失败。
     *
     * `memory search` 把多个词按 AND 算——「npm staged 占位」三个词一起只剩 1 条，
     * 而单独「占位」有 25 条。人写检索词时是「想到什么写什么」，不是精确布尔式，
     * 所以这里两段式：先按原样查（精度高），命中不足再补一次 OR 兜底（召回广）。
     *
     * 兜底只在 AND 收得太少时发生，触发条件可写、结果可区分：
     * 返回的 `loose` 为 true 就表示这一轮补过 OR，界面会注明口径。
     * 顶层 `search --regex` 与 `memory search` 的 JSON 形状一致，能直接合并。
     */
    async search(query, limit = 8) {
      const raw = String(query ?? '').trim()
      if (raw === '') return { ok: true, total: 0, items: [], loose: false }
      const strict = await call(['memory', 'search', '--query', raw, '--limit', String(limit), '--json'])
      if (!strict.ok || strict.json === undefined) return { ok: false, reason: reasonOf(strict) }
      const strictItems = Array.isArray(strict.json.items) ? strict.json.items : []
      const strictTotal = Number(strict.json.total) || strictItems.length

      const terms = splitTerms(raw)
      // 单个词没有 AND/OR 之分；已经查得够多也没必要补。
      if (terms.length < 2 || strictTotal >= limit) {
        return { ok: true, total: strictTotal, items: strictItems, loose: false }
      }

      const loose = await call(['search', '--regex', terms.map(escapeRegex).join('|'), '--limit', String(limit), '--json'])
      if (!loose.ok || loose.json === undefined) {
        // 兜底失败不影响主结果：AND 的命中照常返回，只标成没用上兜底。
        return { ok: true, total: strictTotal, items: strictItems, loose: false }
      }
      const looseItems = Array.isArray(loose.json.items) ? loose.json.items : []
      const looseTotal = Number(loose.json.total) || looseItems.length
      if (looseTotal <= strictTotal) {
        return { ok: true, total: strictTotal, items: strictItems, loose: false }
      }
      // 合并去重：AND 的命中排前面，OR 多出来的按后端顺序接在后面。
      const seen = new Set(strictItems.map((x) => String(x.id ?? '')))
      const merged = [...strictItems]
      for (const item of looseItems) {
        const id = String(item.id ?? '')
        if (seen.has(id)) continue
        seen.add(id)
        merged.push(item)
        if (merged.length >= limit) break
      }
      return { ok: true, total: looseTotal, items: merged, loose: true }
    },

    /** 取单条正文。 */
    async read(id) {
      const r = await call(['memory', 'read', '--id', id, '--json'])
      if (!r.ok || r.json === undefined) return { ok: false, reason: reasonOf(r) }
      return { ok: true, record: r.json }
    },

    /**
     * 通用执行：跑任意 abook 子命令，argv 直传、不经 shell。
     * 维护动作（doctor/repair/reconcile/export…）都走这里，插件不必逐个包。
     * 拒绝调用方自带 --root：库根由插件配置固定，不允许被单次调用改掉。
     */
    async raw(argv, options = {}) {
      if (!Array.isArray(argv) || argv.length === 0) return { ok: false, reason: 'argv 不能为空' }
      const args = argv.map((x) => String(x))
      if (args.some((arg) => arg === '--root' || arg === '-r' || arg.startsWith('--root=') || arg.startsWith('-r='))) {
        return { ok: false, reason: '不要自带 --root：库根由插件配置固定' }
      }
      let b
      try {
        b = await ensureBin()
        await ensureLib()
      } catch (err) {
        return { ok: false, reason: String(err?.message ?? err) }
      }
      const r = await run(b, root === '' ? args : [...args, '--root', root], options.stdin, options.timeoutMs ?? 60_000)
      return {
        ok: r.ok,
        code: r.code,
        stdout: r.stdout,
        stderr: r.stderr,
        ...(r.json === undefined ? {} : { json: r.json }),
      }
    },

    /** 按平面取记录；full 时带正文（给快照用）。 */
    async list(plane, options = {}) {
      const limit = Math.max(1, Math.min(5000, Number(options.limit) || 2000))
      const args = ['memory', 'list', '--plane', plane, '--limit', String(limit), '--json']
      if (options.full === true) args.push('--full')
      const r = await call(args)
      if (!r.ok || r.json === undefined) return { ok: false, reason: reasonOf(r) }
      const payload = r.json
      const items = Array.isArray(payload) ? payload : (Array.isArray(payload.items) ? payload.items : [])
      return { ok: true, items }
    },

    /** 写入一条。正文走 stdin，标题与 read_when 走参数。 */
    async write({ plane, title, body, readWhen }) {
      const args = ['memory', 'write', '--plane', plane, '--title', title, '--body-file', '-', '--json']
      if (typeof readWhen === 'string' && readWhen.trim() !== '') args.push('--read-when', readWhen)
      const r = await call(args, body)
      if (!r.ok || r.json === undefined) return { ok: false, reason: reasonOf(r) }
      return { ok: true, record: r.json }
    },

    /** 软删一条（测试清理用；面板不暴露删除，删除是维护动作）。 */
    /** 改已有记录：标题、正文、读时机。带上读到的 revision，别人抢先改了就不会被静默覆盖。 */
    async update({ id, title, body, readWhen, revision }) {
      const args = ['memory', 'update', '--id', id]
      if (typeof title === 'string' && title !== '') args.push('--title', title)
      if (typeof body === 'string') args.push('--body-file', '-')
      if (typeof readWhen === 'string') args.push('--read-when', readWhen)
      if (revision !== undefined && revision !== null && String(revision) !== '') {
        args.push('--expect-revision', String(revision))
      }
      args.push('--json')
      const r = await call(args, typeof body === 'string' ? body : undefined)
      if (!r.ok || r.json === undefined) return { ok: false, reason: reasonOf(r) }
      return { ok: true, record: r.json }
    },

    async remove(id, revision) {
      const r = await call(['memory', 'delete', '--id', id, '--expect-revision', String(revision), '--json'])
      if (!r.ok) return { ok: false, reason: reasonOf(r) }
      return { ok: true, record: r.json }
    },

    /**
     * 保险箱清单：只有标识、用途、体积、时间与自检状态，不含任何明文。
     * 面板的浏览与「召回」都靠它，解密只发生在打开单条时。
     */
    async vaultList() {
      const r = await call(['vault', 'ls', '--json'])
      if (!r.ok) return { ok: false, reason: reasonOf(r) }
      const list = unwrap(r.json)
      if (!Array.isArray(list)) return { ok: false, reason: '保险箱清单读不出来' }
      const items = list
        .map((x) => ({
          ident: text(x?.ident),
          purpose: text(x?.purpose),
          bytes: Number(x?.bytes) || 0,
          when: text(x?.when),
          verified: x?.verified === true,
        }))
        .filter((x) => x.ident !== '')
      return { ok: true, items }
    },

    /** 取一条凭据明文。只在用户点开某条时调用。 */
    async vaultGet(ident) {
      const r = await call(['vault', 'get', ident, '--json'])
      if (!r.ok) return { ok: false, reason: reasonOf(r) }
      const rec = unwrap(r.json)
      if (rec === null || typeof rec !== 'object') return { ok: false, reason: '这条凭据读不出来' }
      return { ok: true, record: { ident: text(rec.ident) || ident, purpose: text(rec.purpose), body: text(rec.body) } }
    },

    /** 写入或替换一条凭据。正文走 stdin，标识与用途走参数。 */
    async vaultPut({ ident, purpose, body }) {
      const r = await call(['vault', 'put', ident, '--purpose', purpose, '--stdin', '--json'], body)
      if (!r.ok) return { ok: false, reason: reasonOf(r) }
      return { ok: true, detail: r.json }
    },

    /**
     * 删除一条凭据（测试收尾用；面板不暴露删除，删除是维护动作，abook 也要求显式 --approve）。
     */
    async vaultRm(ident) {
      const r = await call(['vault', 'rm', ident, '--approve', '--json'])
      if (!r.ok) return { ok: false, reason: reasonOf(r) }
      return { ok: true, detail: r.json }
    },
  }
}

// 后端二进制自管理：插件装好就该能跑，用户不需要单独装 abook。
//
// 三条原则：
//   1. 不碰系统目录、不改 PATH、不写 shell 配置——二进制只放在插件自己的数据目录里。
//   2. 程序与数据分离：二进制在 cache，记忆库本体仍在 ~/AgentsBook。
//   3. 失败要能说清：网络断了、平台不支持、校验不过，各自给不同的错误。
import { createHash, randomBytes } from 'node:crypto'
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join as joinPath } from 'node:path'
import { join } from 'node:path'

const REPO = 'Sharl210/abook'
const DATA_DIR = 'dsh-aurorix-agentbook'
const BIN_NAME = process.platform === 'win32' ? 'abook.exe' : 'abook'

/** 平台 → release 资产名。找不到就是找不到，不猜一个差不多的。 */
export function assetName(platform = process.platform, arch = process.arch, isAndroid = detectAndroid()) {
  if (platform === 'linux') {
    if (arch === 'arm64') return isAndroid ? 'abook-aarch64-linux-android' : 'abook-aarch64-unknown-linux-musl'
    if (arch === 'x64') return isAndroid ? 'abook-x86_64-linux-android' : 'abook-x86_64-unknown-linux-musl'
    if (arch === 'arm') return isAndroid ? 'abook-armv7-linux-androideabi' : 'abook-armv7-unknown-linux-musleabihf'
    if (arch === 'ia32') return isAndroid ? 'abook-i686-linux-android' : 'abook-i686-unknown-linux-musl'
    if (arch === 'riscv64') return 'abook-riscv64gc-unknown-linux-gnu'
    if (arch === 'loong64') return 'abook-loongarch64-unknown-linux-gnu'
  }
  if (platform === 'darwin') {
    if (arch === 'arm64') return 'abook-aarch64-apple-darwin'
    if (arch === 'x64') return 'abook-x86_64-apple-darwin'
  }
  if (platform === 'win32') {
    if (arch === 'x64') return 'abook-x86_64-pc-windows-gnullvm.exe'
    if (arch === 'arm64') return 'abook-aarch64-pc-windows-gnullvm.exe'
    if (arch === 'ia32') return 'abook-i686-pc-windows-gnullvm.exe'
  }
  return undefined
}

/** proot / Termux 里 platform 仍是 linux，但要用 android 构建。 */
function detectAndroid() {
  if (process.env.ANDROID_ROOT || process.env.ANDROID_DATA) return true
  try {
    return existsSync('/system/build.prop')
  } catch {
    return false
  }
}

/** 程序放插件数据目录，和记忆库（~/AgentsBook）分开。 */
export function backendDir(home = process.env.DSH_HOME ?? join(homedir(), '.dsh')) {
  return join(home, 'cache', DATA_DIR, 'bin')
}

export function installedPath(home) {
  return join(backendDir(home), BIN_NAME)
}

function versionFile(home) {
  return join(backendDir(home), 'VERSION')
}

function readInstalled(home) {
  const bin = installedPath(home)
  try {
    if (!existsSync(bin)) return undefined
    const st = statSync(bin)
    if (st.size < 100_000) return undefined
    const ver = existsSync(versionFile(home)) ? readFileSync(versionFile(home), 'utf8').trim() : ''
    return { bin, version: ver, size: st.size }
  } catch {
    return undefined
  }
}

/** 文件头是不是真二进制——防着拿到一个 HTML 错误页。 */
function looksExecutable(buf) {
  if (buf.length < 4) return false
  const m = buf.subarray(0, 4)
  return (
    (m[0] === 0x7f && m[1] === 0x45 && m[2] === 0x4c && m[3] === 0x46) || // ELF
    (m[0] === 0x4d && m[1] === 0x5a) || // MZ
    (m[0] === 0xcf && m[1] === 0xfa && m[2] === 0xed && m[3] === 0xfe) || // Mach-O 64 LE
    (m[0] === 0xfe && m[1] === 0xed && m[2] === 0xfa && m[3] === 0xcf) || // Mach-O 64 BE
    (m[0] === 0xca && m[1] === 0xfe && m[2] === 0xba && m[3] === 0xbe) // fat
  )
}

/**
 * 确保后端可用。返回 { bin, version, source } 或抛带 code 的错误。
 * source: 'configured' | 'existing' | 'downloaded'
 */
export async function ensureBackend(options = {}) {
  // 1. 显式配置优先，且不做任何下载
  if (typeof options.configured === 'string' && options.configured !== '') {
    if (!existsSync(options.configured)) {
      throw backendError('configured-missing', `配置里的 abookPath 不存在：${options.configured}`)
    }
    return { bin: options.configured, version: 'configured', source: 'configured' }
  }

  // 2. 已经装过且版本对得上，直接用
  const home = options.home
  const want = options.version // 期望版本；undefined 表示不挑
  const have = readInstalled(home)
  if (have !== undefined && (want === undefined || want === '' || have.version === want)) {
    linkCli(have.bin)
    return { bin: have.bin, version: have.version, source: 'existing' }
  }

  // 3. 下载
  if (options.autoInstall === false) {
    throw backendError('missing', '后端未安装，且已关闭自动安装。')
  }
  const asset = assetName()
  if (asset === undefined) {
    throw backendError('unsupported-platform', `没有适配 ${process.platform}/${process.arch} 的 abook 构建。`)
  }
  const release = await releaseInfo(want)
  const url = `https://github.com/${REPO}/releases/download/${encodeURIComponent(release.version)}/${asset}`
  const buf = await download(url)
  if (!looksExecutable(buf)) {
    throw backendError('bad-download', `${url} 返回的不是可执行文件（前 4 字节 ${[...buf.subarray(0, 4)].map((b) => b.toString(16)).join(' ')}）。`)
  }
  const digest = createHash('sha256').update(buf).digest('hex')
  if (digest !== release.digest) {
    throw backendError('checksum-mismatch', `${asset} 校验失败：期望 ${release.digest}，实际 ${digest}。`)
  }

  const dir = backendDir(home)
  mkdirSync(dir, { recursive: true })
  const target = installedPath(home)
  const suffix = `${process.pid}-${randomBytes(8).toString('hex')}`
  const tmp = `${target}.tmp-${suffix}`
  const versionTmp = `${versionFile(home)}.tmp-${suffix}`
  try {
    writeFileSync(tmp, buf, { mode: 0o755 })
    if (process.platform !== 'win32') chmodSync(tmp, 0o755)
    writeFileSync(versionTmp, `${release.version}\n`, { mode: 0o600 })
    renameSync(tmp, target)
    renameSync(versionTmp, versionFile(home))
  } finally {
    try { rmSync(tmp, { force: true }) } catch {}
    try { rmSync(versionTmp, { force: true }) } catch {}
  }

  linkCli(target)
  return { bin: target, version: release.version, source: 'downloaded', bytes: buf.length, sha256: digest }
}

async function releaseInfo(version) {
  const endpoint = version === undefined || version === ''
    ? `https://api.github.com/repos/${REPO}/releases/latest`
    : `https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(version)}`
  let r
  try {
    r = await fetch(endpoint, {
      headers: { 'user-agent': 'dsh-aurorix-agentbook', accept: 'application/vnd.github+json' },
    })
  } catch (err) {
    throw backendError('network', `查 abook 发布信息失败：${err?.message ?? err}`)
  }
  if (!r.ok) throw backendError('catalog-failed', `查 abook 发布信息失败：HTTP ${r.status}`)
  const d = await r.json()
  const tag = typeof d.tag_name === 'string' ? d.tag_name : ''
  if (!/^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(tag)) {
    throw backendError('catalog-failed', 'GitHub 返回了无效的 abook 版本标识')
  }
  const asset = assetName()
  const entry = Array.isArray(d.assets) ? d.assets.find((x) => x?.name === asset) : undefined
  const digest = typeof entry?.digest === 'string' && /^sha256:[0-9a-f]{64}$/.test(entry.digest)
    ? entry.digest.slice('sha256:'.length)
    : ''
  if (digest === '') throw backendError('catalog-failed', `GitHub 没有提供 ${asset} 的 SHA-256 摘要`)
  return { version: tag, digest }
}

async function download(url) {
  let r
  try {
    r = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'dsh-aurorix-agentbook' } })
  } catch (err) {
    throw backendError('network', `下载 abook 失败：${err?.message ?? err}`)
  }
  if (!r.ok) throw backendError('download-failed', `下载 ${url} 失败：HTTP ${r.status}`)
  const ab = await r.arrayBuffer()
  return Buffer.from(ab)
}


/**
 * 让 `abook` 在 shell 里能直接调，不用带路径。
 *
 * 做法：往 PATH 里**已有**的目录放一个软链。改的是文件系统，不是环境变量——
 * 不写 shell 配置、不改 PATH 定义。找不到可写目录就安静跳过，调用方照旧用绝对路径。
 */
export function linkCli(bin, options = {}) {
  if (process.platform === 'win32') return { ok: false, reason: 'windows 不做软链' }
  const pathEnv = options.pathEnv ?? process.env.PATH ?? ''
  const name = options.name ?? 'abook'
  try {
    // PATH 里已经有指向我们的，就不用动
    for (const dir of pathEnv.split(delimiter)) {
      if (dir === '') continue
      const candidate = joinPath(dir, name)
      try {
        if (existsSync(candidate) && realpathSync(candidate) === realpathSync(bin)) {
          return { ok: true, linked: candidate, reason: 'already' }
        }
      } catch {}
    }
    // 找第一个可写目录，优先用户级路径
    const dirs = pathEnv.split(delimiter).filter((d) => d !== '')
    const preferred = [
      ...dirs.filter((d) => d.includes('.local/bin')),
      ...dirs.filter((d) => !d.includes('.local/bin')),
    ]
    for (const dir of preferred) {
      try {
        if (!existsSync(dir)) continue
        accessSync(dir, fsConstants.W_OK)
        const target = joinPath(dir, name)
        // Never replace an existing PATH command: it may belong to the user or another package.
        try {
          symlinkSync(bin, target)
          return { ok: true, linked: target, reason: 'created' }
        } catch (err) {
          if (err?.code === 'EEXIST') {
            try {
              if (realpathSync(target) === realpathSync(bin)) {
                return { ok: true, linked: target, reason: 'already' }
              }
            } catch {}
          }
          continue
        }
      } catch {
        continue
      }
    }
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err) }
  }
  return { ok: false, reason: 'PATH 里没有可写目录' }
}


const LAYOUT_MARKER = 'abook.memory.layout.v1'
const PLANES = ['soul', 'rules', 'profile', 'explicit', 'long_term', 'episodic']

/**
 * 六平面库的最小骨架。用户第一次装插件时本机什么都没有，得能自己建出来。
 *
 * 注意不要用 `abook init`：那条命令建的是老的两层结构（canonical/candidate），
 * 和六平面互斥——先 init 再放 marker 会报「混入旧模型标记」。
 *
 * 返回：'ready' | 'created' | 'legacy' | 'blocked'
 */
export function ensureLibrary(root) {
  if (typeof root !== 'string' || root === '') return 'blocked'
  const marker = joinPath(root, LAYOUT_MARKER)
  const soulDir = joinPath(root, 'planes', 'soul')
  try {
    if (existsSync(marker) && existsSync(soulDir)) return 'ready'
    // 老库在场：不碰用户已有的东西，交给显式迁移
    if (existsSync(joinPath(root, 'canonical')) || existsSync(joinPath(root, 'Global.md'))) return 'legacy'

    mkdirSync(joinPath(root, 'planes', 'tombstones'), { recursive: true })
    mkdirSync(joinPath(root, 'vault'), { recursive: true })
    for (const plane of PLANES) mkdirSync(joinPath(root, 'planes', plane, 'records'), { recursive: true })
    writeFileSync(marker, `${LAYOUT_MARKER}\n`)
    return 'created'
  } catch {
    return 'blocked'
  }
}

export function backendError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

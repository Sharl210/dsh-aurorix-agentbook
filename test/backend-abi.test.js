import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { assetName, backendDir, detectAndroid, ensureBackend, packageVersion, VENDOR_DIR } from '../lib/backend.js'

const androidEnv = { ANDROID_ROOT: '/system', ANDROID_DATA: '/data' }
const mounted = (path) => path === '/system/build.prop'

test('后端按 Node 用户态选择，不把 Ubuntu 的 Android 挂载误当成 Bionic', () => {
  assert.equal(detectAndroid('linux', androidEnv, () => ({ header: { glibcVersionRuntime: '2.39' } }), mounted), false)
  assert.equal(detectAndroid('linux', androidEnv, () => ({ sharedObjects: ['/lib/ld-musl-aarch64.so.1'] }), mounted), false)
  assert.equal(detectAndroid('linux', androidEnv, () => ({ sharedObjects: ['/apex/com.android.runtime/lib64/bionic/libc.so'] }), mounted), true)
  assert.equal(detectAndroid('linux', {}, () => ({}), () => false), false)
  assert.equal(detectAndroid('android', {}, () => ({}), () => false), true)
  assert.equal(assetName('android', 'arm64', false), 'abook-aarch64-linux-android')
})

test('旧 Android 缓存不混入 Ubuntu 后端，命令仍保留真实错误输出', {
  skip: process.platform !== 'linux' || process.arch !== 'arm64' || !process.report?.getReport().header.glibcVersionRuntime,
}, async () => {
  const home = mkdtempSync(join(tmpdir(), 'agb-abi-cache-'))
  try {
    const dir = backendDir(home)
    const old = join(dir, 'abook')
    mkdirSync(dir, { recursive: true })
    copyFileSync(join(VENDOR_DIR, 'abook-aarch64-linux-android'), old)
    writeFileSync(join(dir, 'VERSION'), packageVersion())
    const backend = await ensureBackend({ home })
    assert.notEqual(backend.bin, old)
    assert.equal(basename(dirname(backend.bin)), 'abook-aarch64-unknown-linux-musl')
    assert.equal((await ensureBackend({ home })).source, 'cached')
    assert.equal((await ensureBackend({ home, configured: old })).bin, old, '显式覆盖保持原行为')

    const version = spawnSync(backend.bin, ['version'], { encoding: 'utf8', timeout: 8000 })
    assert.equal(version.status, 0, version.stderr)
    assert.match(version.stdout, /\(linux\/aarch64\)/)
    assert.equal(version.stderr, '')
    const invalid = spawnSync(backend.bin, ['__invalid_test_command__'], { encoding: 'utf8', timeout: 8000 })
    assert.equal(invalid.status, 2)
    assert.match(invalid.stderr, /未知命令/)
    assert.doesNotMatch(invalid.stderr, /linkerconfig/)
  } finally {
    await rmSync(home, { recursive: true, force: true })
  }
})

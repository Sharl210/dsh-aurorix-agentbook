#!/usr/bin/env node
// 手动从包内解出本平台的后端：node scripts/postinstall.js
//
// **故意没有注册成 npm 的 postinstall**。pnpm 默认不跑依赖的 build script，
// 注册了只会让 `dsh plugin add` 报 ERR_PNPM_IGNORED_BUILDS 并以非零码退出，
// 明明装好了却被判成失败。运行时首次使用才会离线解出。
import { ensureBackend } from '../lib/backend.js'

const label = '[dsh-aurorix-agentbook]'

try {
  const r = await ensureBackend()
  console.log(`${label} 后端就绪：${r.version}（${r.source}）`)
  if (r.sha256) console.log(`${label} sha256 ${r.sha256}`)
  console.log(`${label} 位置 ${r.bin}`)
} catch (err) {
  console.error(`${label} 未能加载内置后端（${err?.code ?? 'unknown'}）：${err?.message ?? err}`)
  process.exitCode = 1
}

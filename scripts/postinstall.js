#!/usr/bin/env node
// 手动拉后端用：node scripts/postinstall.js
//
// **故意没有注册成 npm 的 postinstall**。pnpm 默认不跑依赖的 build script，
// 注册了只会让 `dsh plugin add` 报 ERR_PNPM_IGNORED_BUILDS 并以非零码退出，
// 明明装好了却被判成失败。后端改由运行时惰性安装兜底（空环境实测 2 秒）。
import { ensureBackend } from '../lib/backend.js'

const label = '[dsh-aurorix-agentbook]'

try {
  const r = await ensureBackend()
  console.log(`${label} 后端就绪：${r.version}（${r.source}）`)
  if (r.sha256) console.log(`${label} sha256 ${r.sha256}`)
  console.log(`${label} 位置 ${r.bin}`)
} catch (err) {
  // 网络不通、平台没有构建、GitHub 限流——都不该让 npm install 失败。
  console.warn(`${label} 后端暂未安装（${err?.code ?? 'unknown'}）：${err?.message ?? err}`)
  console.warn(`${label} 不影响安装；首次使用时会自动重试，也可以看 README 的离线安装说明。`)
  process.exitCode = 0
}

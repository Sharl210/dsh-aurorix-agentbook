#!/usr/bin/env node
// 安装期就把对应架构的后端拉下来。
// 失败不阻塞安装：运行时还会再试一次，但那时已经在用了，用户会等。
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

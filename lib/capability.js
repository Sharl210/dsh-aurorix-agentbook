// abook 能力地图：把「二进制能干什么、怎么调」写成模型能直接用的索引。
//
// 为什么需要这一层：`aurorix_abook` 是通用执行器，但只把 85 个命令名原样摆出去，
// 模型看到 `promote` `demote` `txn` `staging` 这些名字并不知道各管什么、参数怎么摆，
// 结果就是要么猜错子命令（`attach sync` 并不存在，真名是 `check`），要么根本想不到用。
//
// 这里分两块，职责不同：
//   1. 静态地图（本文件）：按「你想干什么」分组，每条给一句人话 + 关键参数位。
//      这是知识，不随二进制版本变，写错比不写更坏——每条都对着 `abook describe` 核过。
//   2. 实时契约（describeAll）：并发拉 `abook describe <命令>`，200 毫秒量级，
//      用来核对静态地图有没有和当前二进制漂移；版本升级后先跑一次就知道哪里变了。
import { join } from 'node:path'

/**
 * 命令地图，按任务意图分组。
 * `args` 只写「不看文档就会写错的」参数位，不抄完整契约——完整契约用 `describe` 现取。
 */
export const COMMAND_GROUPS = [
  {
    title: '读：了解库与单条内容',
    hint: '先读再写。`show`/`cat` 默认按 30KB 预算分页，读到多少就是多少。',
    commands: [
      { name: 'state', what: '库状态：记录数、地图数、一致性' },
      { name: 'stats', what: '分布统计（平面/KIND/STATUS），支持 --page' },
      { name: 'paths', what: '各目录绝对路径' },
      { name: 'list | ls', what: '列表，分页：--plane --limit --page' },
      { name: 'show', what: '全字段 + 正文；--page 分页，--fields 看完整字段值', args: 'show <记录> [--page N]' },
      { name: 'cat', what: '只输出正文，默认 30KB 预算分页', args: 'cat <记录> [--page N]' },
      { name: 'get', what: '取单字段；不带字段名则列出字段名与长度', args: 'get <记录> [字段]' },
      { name: 'tree', what: '分支树；有 PARENT 时按层级缩进', args: 'tree [--flat]' },
      { name: 'path', what: '反查记录所属分支链；给分支名则向下展开子树' },
      { name: 'history', what: '某条记录的变更' },
      { name: 'recent', what: '最近变更' },
      { name: 'log', what: '变更记录，带大小；--page N' },
      { name: 'diff', what: '两条记录的差异' },
      { name: 'related', what: '从一条记录走到相邻记录（显式边/共享引用键/共享硬标识符）' },
      { name: 'map | atlas', what: '地图分支概览：分支数、路径数、收录时刻；atlas 可看单分支卡片' },
      { name: 'branch', what: '分支卡片增删改' },
      { name: 'budget', what: '读取量估算：预载与单条读取相对规则上限还剩多少' },
      { name: 'num', what: '短编号与完整编号互查；--of <号> 反查' },
    ],
  },
  {
    title: '找：检索与召回',
    hint: '多词默认 AND（`memory search` 与 `search` 都是），词越多命中越少；要「任一词」就自己拼 --regex a|b。',
    commands: [
      { name: 'memory search', what: '六平面检索，多词 AND；--regex 走正则', args: 'memory search --query <词> --limit N --json' },
      { name: 'search | find', what: '顶层全文检索：字面/正则/模糊/语义', args: 'search --regex "a|b" --limit N --json' },
      { name: 'index-search', what: '同上，旧入口名' },
      { name: 'grep', what: '逐行原文搜索，--context N 给上下文' },
      { name: 'recall', what: '分级召回：词面 → READ_WHEN → 分支摘要' },
      { name: 'index', what: 'Index.md 路由 + 预加载平面；--plane D5 取该条全文' },
      { name: 'identity', what: '凭据身份索引（只有标识，不含任何凭据值）' },
      { name: 'refs', what: '检查正文里的引用是否指得着；--fix 只修能唯一推导的' },
    ],
  },
  {
    title: '写：新增与修改',
    hint: '正文优先走 stdin 或 --body-file -，别把长正文拼进命令行。`update` 支持 --expect-revision 防覆盖。',
    commands: [
      { name: 'memory write', what: '六平面写入：--plane --title --body/--stdin --read-when', args: 'memory write --plane <平面> --title T --stdin' },
      { name: 'memory update', what: '改一条：--id --title --content --expect-revision N', args: 'memory update --id <ID> --content ... --expect-revision N' },
      { name: 'write | add', what: '旧根新建记录（格式标记根自动路由到六平面）', args: 'add --title T --stdin' },
      { name: 'update | edit', what: '改已有记录的头部或正文；stdin 可作为正文输入' },
      { name: 'append | prepend', what: '正文末尾追加 / 开头插入', args: 'append <记录> --body ...' },
      { name: 'patch', what: '按文本替换，可限定字段' },
      { name: 'set | unset', what: '改单个字段 / 删正文里的一段' },
      { name: 'rename', what: '改标题' },
      { name: 'copy | cp', what: '复制成新记录' },
      { name: 'move | mv', what: '换分支' },
      { name: 'delete | rm', what: '默认只标 DELETED，--hard 才物理删', args: 'rm <记录> [--hard]' },
      { name: 'restore', what: '恢复被删记录' },
      { name: 'split | merge', what: '一条拆成多条 / 多条合一' },
    ],
  },
  {
    title: '附件（文件域）',
    hint: '子命令只有五个：list / add / get / rm / path / check。附件放在 <记录>-refs/，`get` 只返回路径不搬字节。',
    commands: [
      { name: 'attach list', what: '列附件', args: 'attach list <记录>' },
      { name: 'attach add', what: '挂一个文件；--name 起名，--move 搬移，大文件 --force', args: 'attach add <记录> <文件> [--name 名字]' },
      { name: 'attach get', what: '拿附件绝对路径（不搬字节）', args: 'attach get <记录> <附件名>' },
      { name: 'attach rm', what: '删一个附件', args: 'attach rm <记录> <附件名>' },
      { name: 'attach path', what: '看这条记录的附件目录' },
      { name: 'attach check', what: '找孤立附件目录（有目录没记录）' },
    ],
  },
  {
    title: '凭据保险箱',
    hint: '凭据平面独立存放，不进普通检索。`ls` 只给标识与用途，正文要 `get` 才解密。',
    commands: [
      { name: 'vault ls', what: '列标识、用途、大小；不含明文' },
      { name: 'vault get', what: '解密单条', args: 'vault get --id <标识> --json' },
      { name: 'vault put', what: '写入或覆盖；--body 或 --stdin', args: 'vault put --id <标识> --purpose P --stdin' },
      { name: 'vault rm', what: '删除一条' },
      { name: 'vault ledger', what: '操作账本' },
      { name: 'vault verify | lint | repair', what: '校验 / 体检 / 修复' },
      { name: 'vault rekey', what: '换主密钥' },
      { name: 'vault export', what: '整箱导出' },
      { name: 'vault import', what: '整箱导入' },
      { name: 'vault name', what: '改标识' },
    ],
  },
  {
    title: '维护：查健康、对账、修复',
    hint: '所有会改文件的命令都先 `--dry-run` 看一遍；`doctor` `reconcile` `repair` 都支持。',
    commands: [
      { name: 'check', what: '格式校验，不改文件' },
      { name: 'lint', what: '风格检查' },
      { name: 'audit', what: '全库格式审计：纠偏多少处、有无 ERROR', args: 'audit [--all] [--json]' },
      { name: 'doctor', what: '诊断；--fix 就地修，--dry-run 只看不改' },
      { name: 'fix | repair', what: '按校验结果修；--only 限定类别，默认预演' },
      { name: 'reconcile', what: '目录/地图/名册三方对账；--dry-run 只看不改' },
      { name: 'recount', what: '按磁盘修正 COUNT/MAXSIZE' },
      { name: 'refresh | sync', what: '按磁盘重建地图路径' },
      { name: 'normalize', what: '旧命名升级为新命名' },
      { name: 'leftover', what: '残留文件' },
      { name: 'recover', what: '检查或应用未完成事务的恢复' },
    ],
  },
  {
    title: '批次与流水',
    hint: '批量改动走 `txn`，先 preview 再 apply，出错能 rollback。',
    commands: [
      { name: 'txn', what: '批次事务：preview / apply / rollback / status' },
      { name: 'promote | demote', what: '候选升正式 / 正式降候选；--all 批量' },
      { name: 'review', what: '晋升记录' },
      { name: 'skill', what: 'Skill 约定与候选管理；子命令见 skill guide' },
      { name: 'commit', what: '写一条变更记录' },
      { name: 'staging', what: '待决暂存件；resolve <名> --decision 结论 结清一件' },
    ],
  },
  {
    title: '导出与迁移',
    hint: '导出前先 `--dry-run`；迁移走隔离树，`--verify` 只读核验。',
    commands: [
      { name: 'export', what: '导出（支持 --out 写文件）' },
      { name: 'migrate', what: '扫描旧库、生成隔离六平面树、只读校验/恢复/回滚/清理残留', args: 'migrate [--format entries] [--activate] [--verify]' },
      { name: 'init', what: '建库骨架' },
    ],
  },
  {
    title: '工具自身',
    hint: '看某个命令的完整契约用 `describe <命令>`，不是猜。',
    commands: [
      { name: 'commands', what: '当前二进制支持的全部命令名' },
      { name: 'describe', what: '命令契约：用法、参数面、是否分页、是否支持 JSON', args: 'describe <命令>' },
      { name: 'help', what: '总帮助' },
      { name: 'version', what: '版本号' },
      { name: 'detect | where', what: '安装位置与平台探测' },
      { name: 'selftest', what: '内置自检；--only N 只跑第 N 条' },
      { name: 'spec', what: '取回被抽离的规范全文；不带名字列目录' },
      { name: 'upgrade | self-update', what: '自更新到最新版' },
      { name: 'install | self-install', what: '自安装到库根' },
    ],
  },
]

/** 一条命令一行，给「想知道全部命令」的场合用。 */
export function commandIndex() {
  const rows = []
  for (const group of COMMAND_GROUPS) {
    for (const c of group.commands) rows.push(`- \`${c.name}\`：${c.what}`)
  }
  return rows.join('\n')
}

/** 完整地图文本：分组 + 每条一句人话 + 关键参数位。 */
export function capabilityText() {
  const blocks = COMMAND_GROUPS.map((group) => {
    const lines = group.commands.map((c) => {
      const base = `- \`${c.name}\`：${c.what}`
      return c.args === undefined ? base : `${base}\n  用法：\`${c.args}\``
    })
    return `**${group.title}**\n${group.hint}\n${lines.join('\n')}`
  })
  return [
    '## abook 能力地图',
    '',
    '记忆库的全部能力都由 `abook` 提供，`aurorix_abook` 用 argv 直传调用它，不经 shell。',
    '下面按「你想干什么」分组。不认识的命令名先 `describe <命令>` 取契约，不要凭名字猜。',
    '',
    ...blocks,
    '',
    '### 三条调用规矩',
    '1. 正文进 stdin：`argv: ["memory","write","--plane","long_term","--title","T","--stdin"]` + `stdin: 正文`。别把长正文拼进 argv。',
    '2. 会改文件的命令先 `--dry-run`：`doctor` `reconcile` `repair` `txn` `migrate` 都支持。',
    '3. 输出不截断：超过单次上限会整份拒收并提示分页。要控篇幅用 `--limit` / `--page` / `--json`，不要接 `head`。',
  ].join('\n')
}

/**
 * 实时核对：并发拉 `abook describe <命令>`，默认 200 毫秒量级。
 * 用途是发现「静态地图和当前二进制不一致」，不是替代静态地图。
 */
export async function describeAll(backend, options = {}) {
  if (backend === undefined) return { ok: false, reason: '后端不可用' }
  const cache = options.cache
  const ttl = options.ttlMs ?? 10 * 60 * 1000
  if (cache !== undefined && cache.value !== undefined && Date.now() - cache.at < ttl) return cache.value

  const listed = await backend.raw(['commands'])
  if (!listed.ok) return { ok: false, reason: String(listed.stderr || listed.stdout || 'commands 失败').trim() }
  const names = String(listed.stdout ?? '').split('\n').map((x) => x.trim()).filter((x) => x !== '')
  if (names.length === 0) return { ok: false, reason: 'commands 没有返回任何命令名' }

  const entries = await Promise.all(names.map(async (name) => {
    const r = await backend.raw(['describe', name])
    return [name, parseDescribe(name, String(r.stdout ?? ''))]
  }))
  const commands = Object.fromEntries(entries)
  const value = { ok: true, commands, names, fetchedAt: Date.now() }
  if (cache !== undefined) {
    cache.value = value
    cache.at = Date.now()
  }
  return value
}

/** 把 `describe` 的五段文本拆成字段，别让调用方再正则一遍。 */
function parseDescribe(name, text) {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l !== '')
  const summary = lines[0] ?? ''
  const body = summary.startsWith(name) ? summary.slice(name.length).trim() : summary
  const usage = lines.find((l) => l.startsWith('用法')) ?? ''
  const paramLine = lines.find((l) => l.startsWith('参数')) ?? ''
  const params = paramLine.replace(/^参数[:：]\s*/, '').split(/\s+/).filter((p) => p !== '')
  return {
    summary: body,
    usage: usage.replace(/^用法[:：]\s*/, ''),
    params,
    paged: lines.some((l) => l.startsWith('分页') && !/不分页/.test(l)),
    json: lines.some((l) => l.startsWith('JSON') && !/不支持/.test(l)),
  }
}

/**
 * 漂移检查：静态地图里写了、但当前二进制没有的命令；以及二进制有、地图没覆盖的命令。
 * 版本升级后先跑一次，就知道该改哪几行。
 */
export function driftOf(described) {
  if (described?.ok !== true) return { ok: false, reason: described?.reason ?? '没有契约数据' }
  const known = new Set(described.names)
  const mapped = new Set()
  const subcommands = new Set()
  for (const group of COMMAND_GROUPS) {
    for (const c of group.commands) {
      for (const alt of c.name.split('|').map((x) => x.trim()).filter(Boolean)) {
        const [head, ...rest] = alt.split(/\s+/)
        mapped.add(head)
        // 「vault import」「memory search」里的第二个词是子命令，不是顶层命令，
        // 不能拿去和 `commands` 的输出对账——那边只有顶层命令名。
        if (rest.length > 0) subcommands.add(`${head} ${rest.join(' ')}`)
      }
    }
  }
  const missing = [...mapped].filter((n) => !known.has(n))
  const uncovered = [...known].filter((n) => !mapped.has(n))
  return { ok: missing.length === 0 && uncovered.length === 0, missing, uncovered, subcommands: [...subcommands].length }
}

/** 地图里每条命令拼成 CLI 手册可用的简表。 */
export function capabilityTable() {
  return COMMAND_GROUPS.flatMap((group) =>
    group.commands.map((c) => ({ group: group.title, name: c.name, what: c.what, args: c.args })),
  )
}

/** 供写盘核对：地图模块自身在哪儿，出问题好定位。 */
export const CAPABILITY_FILE = join(import.meta.dirname ?? '.', 'capability.js')

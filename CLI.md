# abook CLI 全量手册

这一份记录二进制自己的全部命令。插件用的是同一个二进制，所以这里写的东西在插件里、在终端里都成立。

## 怎么直接用

二进制随插件包一起发：`vendor/` 下按平台架构各一份，插件运行时挑对应那份复制到自己的数据目录，全程离线。系统 PATH 里没有它，也不该有。

要用命令行，走插件的 shell 工具（`aurorix_sh`）——它只对那一条子进程前置 PATH，在那里可以直接敲 `abook`：

```sh
abook version        # 看版本与平台标记
abook state          # 库状态：记录数、地图数、一致性
abook help           # 全部命令一览
```

插件自己的二进制落在 `<DSH_HOME>/cache/dsh-aurorix-agentbook/bin/abook`；不改 PATH 变量、不写 shell 配置、不在系统目录留软链。

## 库根

所有命令都可以带 `--root <路径>`，不带就按「程序所在目录 → `$ABOOK_ROOT` → `~/AgentsBook`」推导。

**插件调用时永远显式传 `--root ~/AgentsBook`**——程序在 cache 目录里，靠推导会算错。手动敲命令时可以省，但省了就等于走推导链。

## 三条使用纪律

1. **不要截断输出。** `abook` 的输出是证据本体。接 `head` / `tail` / `cut` / `sed -n 1,5p` 会被它检测到并整份丢弃。篇幅不够用 `--limit` / `--page` / `--per-page` / `--json`。
2. **先看契约再拼参数。** 不确定参数名就跑 `abook describe <命令>`；不要凭印象写。
3. **退码有意义。** `0` 成功、`2` 用法错、`3` 数据问题、`5` 冲突（版本不符）、`6` 完整性失败。非零先读 `--json` 里的 `error.tag`，不要直接重试。

## 写之前先读

改一条记录前先 `abook memory read <id>` 看全文，改的时候带上 `--expect-revision <读到的版本>`。不带的话，两个命令之间别人改了库，你的写入会盖掉它。

删除一律软删（`memory delete`），墓碑保留可恢复；不要物理删文件。

---

## 命令全集

下面 `abook help` 的原样输出，就是二进制的完整命令面：

```text
abook 1.8.243 — 记忆库命令行工具（单二进制，零依赖）

用法: abook [mcp] [stdio]        非交互无参数/显式 mcp 启动 MCP stdio
      abook cli <命令> [参数...] 强制走 CLI；已有 abook <命令> 保持兼容

═══ 先看这两条 ═══
  abook detect              我在什么平台、工具装好没有、该用哪个架构包
  abook help                本帮助
  abook selftest            内置自检（解析/校验/正则/模糊/搜索分级）

═══ 读：了解库 ═══
  init [--root PATH]        初始化一个空记忆库（含地图、名册、保险箱）
  state                     库状态：记录数、地图数、收录时刻、一致性
  stats                     分布：KIND / MATURITY / STATUS，支持 --page
  paths                     打印全部路径
  tree [--flat]             分支树：条目数 / 体积 / 行数 / 最近活跃（有 PARENT 则缩进）
  path <记录|分支>          反查：记录所属分支链；给分支名则向下展开子树
  attach <子命令> <记录>    附件（文件域）：list / add / get / rm / path / check
  budget [记录]             预载与单条读取的字节预算（对照规则上限）
  audit [--all] [--json]    全库格式审计：纠偏了多少处、有无 ERROR
  lint                      头部完整性与命名规范检查
  doctor [--fix]            健康检查
  fix | repair [记录]       修正头部可自动修的项（默认预演，--apply 才写）
  reconcile                 目录 / 地图 / 名册三方对账

═══ 找：搜索（按代价分级，默认 L1）═══
  search <词> [更多词]      多词默认 AND
      --level N             1=字面 2=正则/模糊 3=语义 4=语义+扩展 5=深度
      --regex PAT           正则（自研引擎，支持 [] () | {n,m} \d \w ^ $ \b）
      --fuzzy --distance N  模糊，允许 N 处编辑
      --literal             强制字面
      --raw-lines           按 KEY=value 整行匹配（如 ^ID=）
      --semantic            语义检索（BM25 + 关联扩展）
      --deep                L5 深度扩展      --no-expand  纯词频
      --field F1,F2         限定字段        --context N  片段上下文行
      --lib canonical|candidate|both       --max N
      --include-deleted  --hide-promoted   --case  区分大小写
      --page N --per-page N  --json
  recall <查询词>            分级召回：词面 → READ_WHEN → 分支摘要
  grep <文本>               逐行原文搜索，--context N
  index [关键词]            Index.md 路由
  identity [关键词]         凭据身份索引（Global.md 该节，不含任何凭据值）
  atlas [lib] [--card 分支] 地图分支与卡片字段
  recent                    最近变更
  log [--page N]            变更记录，带大小
  map [canonical|candidate] 地图概览：分支数、路径数、收录时刻

═══ 看：单条记录 ═══
  show <记录>               全字段 + 正文；--page/--per-page 分页；--json
                            --fields 显示完整字段值；--deviations 看纠偏
  get <记录> [字段]         取一个字段；不带字段名则列全部字段名与长度
  cat <记录>                只输出正文
  diff <记录A> <记录B>      字段级差异
  history [关键词]          变更记录，支持 --page
  staging [子命令]          待决暂存件；--show <名> 看全文
  staging resolve <名> --decision 结论 [--ref 记录ID]
                            结清一件：原文保留，结论追加，移入 staging/closed/
  review [关键词]           晋升记录；--show <名> 看全文
  memory <子命令>           显式六平面库：init/index/outline/context/paths/export/write/read/list/search/update/delete/restore；index 全量读常驻层正文，outline 只列按需层标题；格式标记根的常用旧入口也自动路由到六平面，旧根行为保留
      --plane soul|rules|profile|explicit|long_term|episodic
      --root PATH --id ID --title T --content TEXT --read-when W --query Q

═══ MCP 主入口（新模型）═══
  mcp                       MCP stdio；现代客户端从 server/discover/tools/list 发现
  memory <子命令>           六平面结构化记忆：soul/rules/profile/explicit/long_term/episodic
      context/index/paths/export/write/read/list/search/update/delete/restore
  memory_batch_*             批量预览、应用、状态和回滚
  vault <子命令>             credentials 独立保险箱，不进入普通记忆 export

旧 `write`/`promote`/`demote`/`candidate`/`canonical` 入口只为历史库迁移和兼容保留，不属于新 MCP 生命周期。

═══ 写：旧 CLI 兼容改动（新 MCP 请用 memory_*）═══
  write --title T --read-when W --body-file F
      --kind --maturity --authority --summary --keys --concepts --entities
      --not-for --evidence --uncertainty --source --related --supersedes
      --branch --project --task --session --lib candidate|canonical
      --dry-run --approve
  edit <记录> --body-file F 整篇重写正文（--dry-run --approve）
  set <记录> <字段> <值>    改单个字段
  unset <记录> <字段>       删单个字段
  append <记录>             追加正文（--text / --file / stdin）
  prepend <记录>            前置正文
  patch <记录> --old A --new B [--field F] [--all]   文本替换
  update <记录> --title T ...   批量改字段
  delete <记录> [--hard]    软删（默认）/ 物理删
  commit --slug S --body-file F  写一条 canonical/commits 变更记录（--dry-run）
  restore <记录>            恢复软删
  rename <记录> <新名> [--title]   改名或改标题
  move <记录> <分支>        换分支
  copy <记录> [--to canonical|candidate]   复制
  merge <记录A> <记录B> ... [--title T] [--remove-sources]   合并成新记录（源记录标记 SUPERSEDED，仍可检索）
  split <记录> --at <文本>  在指定位置拆成两条
  promote <候选> [--branch B]    候选 → 正式（需 --approve）
  promote --all [--kind K] [--maturity M] [--q 词] [--branch B]
          把候选库里所有尚未晋升的记录一次晋升完（需 --approve）。
          已晋升的溯源副本不计入，已软删的跳过并列出。
          地图、索引、计数、变更日志各写一次，不是每条各写一次。
  demote <正式>             正式 → 候选（需 --approve）

═══ 修：格式问题 ═══
  check [记录|-]            检查一条（或 stdin），只报不改
  refs [--fix]              全库检查引用是否指得着；--fix 只修能唯一推导的
  related <ID>              从一条记录走到相邻记录（显式引用/共享键/共享硬标识符）
  num [记录]                短编号（C1/N2）与完整编号互查
  num --of <号>             反查：短号 -> 完整编号
  repair [记录] [--apply]   按校验器自动修复，默认预演
  normalize [lib] [--dry-run]   旧命名升级为新方案
  refresh [lib]             按磁盘重建地图并推进收录时刻
  sync                      同步 Global 计数与地图收录时刻

═══ 保险箱 ═══
  vault ls                  列条目（标识 + 用途）
  vault get <标识>          取明文；--purpose-only 只给用途
  vault put <标识> --purpose P (--body B | --body-file F | --stdin)
  vault rm <标识>           删除条目
  vault lint                名册与目录对账
  vault repair              重建名册
  vault verify              逐条解密自检
  （别名：list/ledger/names/reconcile）

═══ 迁移与事务 ═══
  migrate [--format entries] [--staging-root PATH] [--activate]  扫描旧库；可生成并激活隔离六平面迁移树
                             --verify [--staging-root PATH] [--source-root PATH] 只读核验迁移树
                             --recover 处理迁移 receipt 的崩溃恢复
                             --rollback --backup-root PATH 回滚到迁移前库
  txn preview|apply|rollback|status  批次事务操作
  recover [--dry-run|--apply]  未完成事务恢复

═══ 安装与平台 ═══
  detect                    平台识别 + 库根自检（程序是否与库同目录）
  install [--url URL]       首次安装：下载本机架构的二进制，放进库根
  upgrade [--check]         自我更新：按当前架构取最新版并替换正在运行的这个文件
                            源按序回退（GitHub → 三个镜像 → jsDelivr），
                            下来先校验 sha256 再跑自检，不过就回滚
                            --check 只查询不安装；--url 指向镜像或本地目录
  commands                  机器可读：本二进制真正分派的全部命令名（每行一条）
  describe [命令]           查询某个命令允许的参数（AI 调用前先用它核对，别猜）
  branch <列出|加|改名|删> 管理地图分支卡
  recount                   按磁盘实际重算各分支 COUNT/MAXSIZE
  leftover [--apply]        扫描中断写入残留的 .tmp 文件（--apply 才删）
  version                   版本

═══════ 通用参数 ═══
  --page N --per-page N     所有列表命令都分页（默认 200，0=不分页）
  --json                    机器可读输出
  --dry-run                 预演，不写盘
  --approve                 授权写正式库
  --root PATH               指定库根（覆盖自动定位）

═══ 库根怎么定（不依赖环境变量）═══
  程序自己所在的目录就是库根：abook 和 Global.md / Index.md 放在一起，
  谁都不用 export 什么，换 shell、换会话、换调用方式，答案都一样。
  优先级从高到低：
    1. --root 显式指定
    2. 程序所在目录（该目录含 Global.md / Index.md / canonical / candidate）
    3. ABOOK_ROOT（仅为老脚本兼容，可留空）
    4. ~/AgentsBook

═══ 环境变量（全部可留空，不设也能正常工作）═══
  ABOOK_ROOT        仅兼容老脚本；与程序所在目录冲突时以程序目录为准
  ABOOK_UTC_OFFSET  UTC 偏移秒数（默认自动探测）
  ABOOK_BASE_URL    安装下载基址

═══ 退出码 ═══
  0 成功  2 用法  3 未找到  4 需批准/受阻  5 完整性问题  6 IO

═══ 每个命令接受哪些参数 ═══
写错参数名会被直接拒绝（不会静默忽略）。下面按命令列出可用的值参数。

有 --json 的命令（输出单个可解析 JSON 文档，其余命令传了会被拒绝）：
  state stats paths tree audit list show get diff recall search grep
  index atlas recent log history budget export reconcile vault
  detect version selftest

  write      --title --read-when --not-for --body-file --lib --approve --dry-run --force
  update     --title --body --body-file --approve --dry-run
  set        --value --dry-run
  unset      --text --file --body
  append     --text --file --dry-run
  prepend    --dry-run
  patch      --old --new --field --in --all --dry-run
  rename     --title --dry-run
  move       --dry-run
  copy       --to --approve --dry-run
  merge      --title --remove-sources --approve --dry-run
             合并结果是一条新记录；--remove-sources 把源记录标成 SUPERSEDED
             （仍留在库里可检索，不等于删除）
  split      --at --dry-run
  delete     --hard --approve --dry-run
  restore    --approve --dry-run
  promote    --branch --approve --force --dry-run
  demote     --approve --dry-run

  show       --field --fields --page --per-page --deviations --json
  list       --lib --kind --status --maturity --tag --q --page --per-page
  recall     --q --limit --all --body --raw --include-promoted --json
  export     --lib --format --out --include-deleted
  index      --limit
  atlas      --card
  history    --limit
  recent     --limit
  budget     --json

  search     --field --lib --max --case
             --regex|--re|--literal|--exact   精确/模式匹配
             --fuzzy|--approx --distance N    模糊（编辑距离）
             --whole-line                     整行匹配
             --semantic|--sem --level 1..5    分级语义
             --deep --min-score N --context N 深度/阈值/上下文行
             --and --no-expand --lines --raw-lines --hide-promoted --include-deleted
  grep       --context

  vault      子命令：ls get put rm ledger export import verify rekey
                     lint（名册对账） repair（重建名册） names（只列文件名）
  skill      子命令：guide new candidate candidates read decide lint path
                     Skill 约定与候选反哺；候选落 ~/AgentSkills/<名>/candidates/
  spec       不带名字列目录；spec <名> 取回该规范全文
                     可用：plan ulw security compaction maintenance magic skill
                           attach vault stopbudget integrity ui promote curation
  detect  install  upgrade  self-update  version  selftest  migrate  txn  recover  help

═══ 参数拼写容错 ═══
  --limit / --size 会被当成 --per-page；--offset 当成 --page。
  其余拼错的名字会立刻报错并给出最接近的正确写法，不会静默当没看见。


═══ 分级搜索怎么选 ═══
代价随库增长，下表是相对量级不是固定耗时；括号内为 508 条 / 2.7MB 实测。
  L1 最省   确定记得原词          → search 词                    （约 23ms）
  L2 中     记不准 / 要模式匹配    → search 词 --fuzzy / --regex  （约 39ms）
  L3 较高   只有概念，词不确定     → search 词 --level 3          （约 95ms）
  L4 较高   想找"换个说法的同一件事" → search 词 --semantic         （约 94ms）
  L5 最高   准确定位不到，要广撒网  → search 词 --deep              （约 98ms）

L3/L4/L5 都要先建整库索引，所以三者耗时接近；差别在扩展轮次能捞到
多少前几档漏掉的东西，而不是快慢。日常用 L1/L2，找不到再往上加。
```

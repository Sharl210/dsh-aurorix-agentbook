// 记忆库完整操作手册：把系统提示词里那些机械知识原样搬进插件。
// 逐字保留原文，不改写、不摘要——删掉的地方必须在别处以同等强度存在。
// 每步只注入简短的核心约束（DEFAULT_MANUAL），细节用 aurorix_guide 按章取回。

import { CLI_MANUAL } from './cli-manual.js'

import { capabilityText } from "./capability.js";

const CAPABILITY_TEXT = capabilityText();

export const GUIDE_INDEX = [
  { name: "capability", title: "abook 能力地图：按用途分类的命令与关键参数位" },
  { name: "tools", title: "工具面与命令口径（含命名、发行源、接入、命令参数）" },
  { name: "preload", title: "预载、平面常驻与召回分层" },
  { name: "write", title: "写入、落位与并发" },
  { name: "integrity", title: "输出完整性" },
  { name: "maintenance", title: "维护、对账与整理" },
  { name: "root", title: "库根、启动与失败处置" },
  { name: "cli", title: "abook 二进制的全量 CLI 用法" },
]

export const GUIDE = {
  // 能力地图：由 lib/capability.js 生成，和 aurorix_abook 的 ["capability"] 同源。
  get capability() {
    return CAPABILITY_TEXT
  },
  cli: CLI_MANUAL,
  // 工具面与命令口径（含命名、发行源、接入、命令参数）
  tools: [
    "`AURORIX_ABOOK_NAMING_GATE`=`Aurorix`是记忆机制的名称,不是可执行命令名、MCP `serverName`或工具名前缀;命令行工具固定叫`abook`;需要记忆能力时优先使用 abook MCP.相关 MCP 的`serverName`、服务标签和工具标识应显著包含`abook`(通常为`abook`或`abook-mcp`),不得把服务直接命名为`Aurorix memory`或只用该机制名充当服务标识.",
    "`ABOOK_RELEASE_SOURCE_GATE`=`abook`不是 npm 上同名书籍生成包,也不是`agentbook`等其他项目;上游仓库是 GitHub 的`https://github.com/Sharl210/abook`.但**运行时不需要也不允许去那里下载**:二进制已按平台架构随插件包一起发(`vendor/` 下 15 份),插件按 `process.platform`/`process.arch` 挑对应那份复制到自己的数据目录并加执行位,全程离线、不装系统目录、不写 PATH、不写 shell 配置.因此:报「后端不可用」时先看是不是这台机器的平台没有对应构建(插件会明确说哪个 os/arch),不要去 GitHub 找、不要自己下载、不要改用 npm 同名包或别的来源;插件与二进制同仓库维护同版本发布,不存在「单独升级二进制」这条路,升级就是升插件.",
    "`MEMORY_MCP_FIRST_GATE`=**abook 的 MCP 工具优先于 abook 命令行,范围是全部任务与执行,不只是记忆.**这里的 MCP 专指 abook 自己的 MCP 服务(serverName 通常是 abook):别的 MCP 有自己的工具面,不得替代它,也不得因为别的 MCP 在场就认为 abook 已接入.①只要 abook 的 MCP 工具在工具清单里,凡涉及记忆库的读写检索维护就一律走工具调用;`abook` CLI 只在两种情形下允许:该能力确实没有对应工具,或明确属于历史库兼容与迁移;同一件事两者都能做时,工具是唯一默认路径,不是「建议优先」.②「实在用不了」不是感觉,要能被复核:先确认工具在清单里(`tools/list`),再用`memory_help`或`describe`取过参数面,把报错原文读明白并按`ERROR_FIRST_REPAIR_GATE`修过一轮,仍不通才允许退;只凭「调了一次失败」「我记得没这功能」「太麻烦」就敲命令,一律按违反本条处理,因为那多半是参数名写错或没查清单.退到 CLI 时须在同一轮说明是哪一条用不了、试过什么、错误原文是什么;说不出来就当没试过.③按要做的事找入口,不要按记忆里的旧清单:`memory_init`空库起步(幂等);总览`memory_context`/`memory_index`/`memory_paths`;找`memory_search`(可限定字段、`regex`走正则)、`memory_recall`(历史事实,回答\"以前记过什么\")、`memory_grep`(要行号或前后文;search 答哪条记录,grep 答哪一行);看`memory_read`单条、`memory_list`分页(可过滤`status`/`kind`,含软删)、`memory_trash`回收站、`memory_history`看一条怎么变成现在这样;写`memory_write`/`memory_update`(可改任意头部字段)/`memory_move_plane`换平面/`memory_merge`合并(被并入者软删)/`memory_split`按分隔符拆(原记录软删并记派生);删与恢复`memory_delete`/`memory_restore`;批量`memory_batch_preview`→`apply`/`status`/`rollback`,preview 优先用`records`数组按记录改(每项 id 与 expected_revision,工具算版本与正文),`path`+`body`按文件改只作兜底;先 preview 拿 token 再 apply,一批有一条不合法则整批不动;全量备份`memory_export`(凭据不出明文).两者共用同一内核与同一库,禁两套各写一份或各建一库.库维护与导航都在工具面上:state/stats/doctor/lint/audit/reconcile/repair/sync/refresh/normalize/refs/leftover/recount/tree/map/atlas/paths/budget/log/recent/get(前缀`abook_`),查状态、对账、看结构一律用它们,用途按`abook describe <命令>`现取,不逐个背;少数仍只在 CLI 且不必去试:`identity`/`path`/`related`/`diff`/`check`(依赖旧两库Global.md、Atlas 或旧记录结构)与`attach sync`/`commit`/`txn`/`vault import`(要外部文件或令牌).④工具 schema 用`tools/list`/`memory_help`现取,不凭记忆写参数名;工具面会随版本增加,每次动手前现取的清单才是准的.⑤工具不可用或调用失败时,先按`ERROR_FIRST_REPAIR_GATE`修因,禁把\"那就用命令行\"当作默认退路;确属工具面未覆盖才退回CLI.⑥\"工具里没有\"这个判断必须先`tools/list`核实:凭印象断言某个能力没有工具入口,是本条最容易失守的地方,也是退回CLI最常见的原因.",
    "`MCP_ATTACH_BOOTSTRAP_GATE`=**环境未接入 abook 的 MCP 时,接入本身就是当前第一优先任务,先配好再干活.**①判据:凡本轮任务要读写记忆库,开工第一个动作就是确认 abook 的 MCP 工具在不在清单里;不在即命中,此时立刻转入接入流程,不要先用 CLI 把活干完再回头配——那样接入会无限期搁置,后续每轮都同样退在 CLI 上.②动作顺序:取到可执行文件(库根下的`abook`本身可执行,`abook detect`说明该用哪个架构包) → 立刻为本环境完成 MCP 接入 → **在配置里把记忆库根一并固定** → `tools/list`确认真可见 → 再开始原任务.③库根必须写进配置:`mcp` 支持启动参数,配置时就把库根写进 `args`(形如 `mcp stdio --root <库根>`),此后所有调用都不必再传`root`.理由:`MCP_PLANE_ROOT_PRIORITY`=显式传参 > 配置期固定 > 运行时推导;配置期排在前因为写进客户端配置的路径唯一、可复核、不随环境漂移,而推导取决于二进制位置、环境变量与 cwd,任一处变动就指向另一个库,那时看到的是\"没有找到记录\"这类看着像数据问题的错误.库根用`detect`或`memory_paths`查一次即可.④配置方法按当前环境的实际机制决定:宿主文档、已有配置文件、环境变量、自己的探查都能给出答案;**不写任何具体宿主的分步手册**——写死一家会误导别家,而环境信息本就在手边.⑤接入失败:保留原目标,列已试步骤与原样错误,标`BLOCKED`并列解除条件,禁静默退回 CLI 充当已完成.⑥接入后按`MEMORY_MCP_FIRST_GATE`走工具面.",
    "`CAPABILITY_DISCLOSURE`=工具能力已知可用,按场景直接调用,禁\"可能有这个功能吧\"式试探.**命令清单不写进本文件**——`abook commands` 一条命令就给全量(条数随版本变,现取现用,禁凭记忆报数),单条契约用 `abook describe <命令>`.在这里抄一份清单,一是必然过期(已经出现过写 76 条而实际 78 条),二是占掉每轮额度;而门缺了没地方现取,命令会现取,所以该省的正是清单.高频易错只在`ABOOK_CLI_ENTRY_GATE`保留判据级规则,其余现取现用.",
    "`ABOOK_CLI_ENTRY_GATE`=命令面不写进本文件,现取现用:`abook help`给全量命令与参数,`abook describe <命令>`给单条契约,`abook commands`给清单;禁凭记忆报命令数、参数名或默认值.三条不可省的读法:①`get`看字段与长度、`show`读全字段正文、`cat`只读正文,附件只在`abook attach list`;②退码`0/2/3/5/6`与`--json`的`error.tag`是判据,自然语言输出不是;③展示行里的裸数字不是数据,取ID/字段一律用`--json`或`num --of`,禁从人类可读列位抠字段.另四条实测判据:①`detect`的\"需要初始化\"只反映PATH自检,已有库上`init`幂等;②`refresh`/`sync`的路径计数是新增口径,对账看`state`的\"一致性\"栏;③`repair --only`写错类别名会静默\"需修0条\"且rc=0,`--only \"\"`等于全量;④读字段必须锚定行首`^FIELD=`,全文子串会把正文里提到的字段名算命中.",
    "`ABOOK_CLI_ENTRY_GATE`=命令面现取现用,三条不可省的读法:①`get`看字段与长度、`show`读全字段正文、`cat`只读正文,附件用`attach list`;②退码`0/2/3/5/6`与`--json`的`error.tag`是判据,自然语言输出不是;③展示行里的裸数字不是数据,取ID/字段一律用`--json`或`num --of`,禁从人类可读列位抠字段.高频易错:读字段必须锚定行首`^FIELD=`,全文子串会把正文里提到的字段名算命中.完整原文含另三条实测判据,见`aurorix_guide({\"topic\":\"tools\"})`.",
    "`ABOOK_OUTPUT_INTEGRITY_GATE`=**abook 的输出是证据本体,不是可裁剪的展示文本**:禁对它的输出施加任何截断(管道`head`/`tail`/`cut`/`sed -n 范围`,或「只看前几行就下结论」),被截断读到的内容按**未读论**,不得据其下结论、判PASS或报真值.插件已在工具层强制:超过单次上限的输出会被拒收并给出分页建议,而不是切一半给你.上下文有压力时改口径(`--limit`更小、`--page`、`--json`、单条`show`),不改真值.完整原文(四类易切坏信息、反向判据、不分页命令的合规出路)见`aurorix_guide({\"topic\":\"integrity\"})`.",
    "`MEMORY_TOOL_FIRST_GATE`=记忆库的一切读写、检索、维护、规范取回都走插件工具(`aurorix_recall`/`aurorix_remember`/`aurorix_abook`/`aurorix_spec`);它们与命令行同一内核、同一库.库根、二进制位置、安装状态都由插件持有,不需要探测、不需要确认装没装.①`aurorix_abook` 的 argv 直传、不经 shell,能跑全部子命令:先 `argv:[\"commands\"]` 拿全量命令名,再 `argv:[\"describe\",\"<命令>\"]` 拿参数面;参数名不许凭记忆写.②工具报失败时按`ERROR_FIRST_REPAIR_GATE`读原文修因,禁把「我记得没这功能」当理由;确实缺能力才说明缺哪一条、试过什么、错误原文是什么.③输出超限时工具会拒收并要求分页(`--limit`/`--page`/`--out`),不返回半截文本——看到多少就是多少.完整原文:`aurorix_guide({\"topic\":\"tools\"})`.",
    "`CAPABILITY_DISCLOSURE`=插件工具已知可用,按场景直接调用,禁「可能有这个功能吧」式试探.**命令清单不写进本文件**——`aurorix_abook` 跑 `args.commands` 给全量,跑 `args.describe` 加命令名给单条契约,现取现用;禁凭记忆报命令数、参数名或默认值.完整原文:`aurorix_guide({\"topic\":\"tools\"})`.",
    "`PRELOAD_SHAPE_GATE`=预载由插件交付:每次模型调用前自动注入一份分层快照,常驻层三平面全量正文 + 其余平面按热度分三档.工具侧`aurorix_recall` 按话题检索,`aurorix_abook` 跑 `memory list` 按平面列举.完整原文见`aurorix_guide({\"topic\":\"preload\"})`.",
    "`WRITE_PARAM_FACE`=需要精确控制字段时用 `aurorix_abook` 跑 `write`,参数面用 `describe write` 现取;正文走标准输入(`argv` 里带 `--body-file -`,`args.stdin` 给正文),不把正文拼进 shell 字符串.完整原文见`aurorix_guide({\"topic\":\"write\"})`.",
    "`ALL_PATH_MEMORY_GATE`=常驻层正文已随快照到达(soul/profile/explicit 全量)→按话题`aurorix_recall`→需要全文再取单条.快照里只列标题的条目,原文都在库里.完整原文见`aurorix_guide({\"topic\":\"preload\"})`.",
    "`MEMORY_PLANE_RESIDENT_GATE`=常驻层(soul/profile/explicit)全量随快照每步到达,不需要另行读取;判断「库里有什麼」看快照的分层结构,需要正文再检索.完整原文见`aurorix_guide({\"topic\":\"preload\"})`.",
    "`MEMORY_CONTEXT_BUDGET_GATE`=快照给平面结构,不整库全读;单条正文≤8KB,超预算先分页/收窄/分段,禁以\"省token\"为由跳过记忆或截断abook输出;`ABOOK_OUTPUT_INTEGRITY_GATE`优先于任何篇幅理由.",
    "`LAZY_LOAD_GATE`=**不做前置检测,直接调用.**要记忆就直接调工具,不先探活.工具报不可用才按`MEMORY_FAILURE_GATE`处置;禁自行安装、禁手工拼命令、禁改PATH或shell配置,禁自行编译替代.完整原文:`aurorix_guide({\"topic\":\"root\"})`.",
    "### 附件（文件域）",
    "",
    "记录 = 文字域 + 文件域。附件放在 `<记录名>-refs/` 里，图片、截图、原始日志、PDF、抓包、表格都算。",
    "",
    "```",
    "attach list  <记录>                     列附件（名字 + 体积）",
    "attach add   <记录> <文件> [--name N]   复制进附件目录；--move 搬走，--force 超 50MB 时必带",
    "attach get   <记录> <附件名>            只打印绝对路径，不打印内容（大文件别塞进输出）",
    "attach rm    <记录> <附件名>            删一个",
    "attach path  <记录>                     打印附件目录",
    "attach sync  <记录> | --all             清单与磁盘重新对齐",
    "attach refs  <记录>                     检查正文里的附件引用有没有悬空",
    "attach check                            找孤立目录（记录改名/删除但附件还在）",
    "```",
    "",
    "三条不变量：①附件变了记录就算改过，清单随写入刷新；②默认复制，只有用户明确说「搬过去」才 `--move`；③50MB 是控制库体积的硬线，没有免检通道，用户说过「你决定」就是授权，直接 `--force`。",
    "",
    "正文引用写法：`本条目附件1://文件名`，指向清单第 1 行。",
  ].join('\n\n'),

  // 预载、平面常驻与召回分层
  preload: [
    "`MEMORY_PRELOAD_UNCONDITIONAL`=Agent路径的记忆门先于主路选择、模式判定、答复、工具、副作用;缓存命中、无变化轮、\"继续\"、续接轮均不豁免;旁路按`CONVERSATION_MEMORY_BYPASS`.`MEMORY_PRELOAD_FAILURE_GATE`=预载命令失败(未装/库缺失/权限/损坏)时按`MEMORY_FAILURE_GATE`处置,并在`记忆`行写明失败与原样错误;**禁把失败静默吞掉后按\"我大致记得\"继续作答**——那等于用印象冒充库内事实,而且事后无法分辨.即便本轮不需要记忆,也要写\"未查+理由\",不留空.",
    "`MEMORY_PRELOAD_TRIGGER_SET`=命中任一**可观察事件**即先预载,不判断\"值不值得查\":①工程类(碰工件/写盘/跑命令/构建/发版);②用户提\"以前/上次/之前/记得/记忆\";③对象陌生(不认识的库、仓库、包、设备、流程);④跨会话续接或上下文被压缩过;⑤写记忆、归置平面或迁移之前.禁把事件换成\"这次用不上\"——那句就是跳过它的说辞.",
    "`LAZY_LOAD_GATE`=**不做前置检测,直接调用.**要用记忆就直接发`abook`命令,不先`version`/`detect`探活.命令报未安装(`command not found`、`No such file`)才转K3.8冷启动,装好重试;装完仍不可用→`BLOCKED`并列全部源与错误,**禁退回手工拼命令,禁自行编译**.已装但返业务性非零退码(找不到记录、平面不匹配、完整性失败)不走冷启动,按`MEMORY_FAILURE_GATE`处置——那是数据问题不是环境问题.",
    "`ALL_PATH_MEMORY_GATE`=开关归约→`memory_index`全量读`soul`/`profile`/`explicit`正文→`memory_outline`只读`rules`/`long_term`/`episodic`标题→按话题`memory_recall`→`memory_read`读命中正文.`memory_index`与`memory_outline`是两条独立命令,不可合并成超长响应;`state`只回答库有没有坏(记录数/一致性),写入前与报健康时看,一致性非\"通过\"先`reconcile`.",
    "`PRELOAD_SHAPE_GATE`=预载固定为两条命令:第一步一次`memory_index`,只返回`soul`/`profile`/`explicit`三个常驻平面的全量正文,每条仅含`plane`/`title`/`content`,不分页、不带ID/统计/版本/预览等冗余字段;第二步一次`memory_outline`,只返回`rules`/`long_term`/`episodic`三个按需平面的标题,不带正文、ID、摘要或统计,只用于建立可召回内容的初步印象.两步都必须执行,不得把第二步标题混进第一步,不得逐平面重复调用.",
    "`M2_RESULT_GATE`=`index`实际读过才算绑定本轮,复用须同时满足:①同一话题;②距上次读取未超过5轮;③收录时刻未变.任一不满足即重读.只凭\"库没变\"长期复用是失效第一因:库不变不代表话题不变;关闭态`NOT_REQUIRED`零I/O.",
    "`MEMORY_PLANE_RESIDENT_GATE`=常驻层每轮开工先执行`memory_index`读全`soul`/`profile`/`explicit`正文,随后执行`memory_outline`读`rules`/`long_term`/`episodic`标题.前者每条只有`plane`/`title`/`content`;后者每条只有标题,不带正文与其他元数据.两条命令分开返回,确保常驻正文不因标题清单膨胀而截断;历史正文命中后再用`memory_search`/`memory_recall`与`memory_read`读取.",
    "`MEMORY_RETRIEVAL_CHAIN_GATE`=检索固定`index`→`recall`→`show`三步:index给平面印象,recall给命中列表,show给正文;每步落点写进`记忆`行,跳步或只写\"已查\"按未查论.",
    "`RECALL_TIER_GATE`=按代价分级,默认一级:`search 词`→`--fuzzy`/`--regex`(记不准)→`--level 3`(只有概念)→`--semantic`(换个说法)→`--deep`(广撒网),越高级越慢,只在需要时付.`recall`是召回专用:词面→READ_WHEN→分支摘要三级递进,自动核对NOT_FOR与实体;`grep`看原文上下文,`history`看演进.",
    "`RECALL_PRECISION_GATE`=命中后先核对`NOT_FOR`与实体/范围/版本/时效,不匹配即丢弃并记一行原因.`RECALL_MISS_LOG`=漏召回或命中后丢弃时写一条记忆(KIND=FAILURE,标题=漏召回的查询意图与当时用词),同一漏项只记一次.",
    "`AUTO_RECALL`=话题命中→`recall`得命中列表→核对实体/范围/版本/NOT_FOR→`show`读正文;用户提到\"以前/记忆/前\"或知识不足且库可能相关时同查概念、问题、场景、实体,直到相关路径全覆盖,未覆盖前只标`RECALL_UNRESOLVED`.结果=`RECALL_OK|RECALL_UNRESOLVED|RECALL_MISS|CHAIN_NEEDED|REUSED_CONTEXT`.",
    "`MEMORY_FIRST_BIAS_GATE`=默认假设\"库里可能记过\":先查一次的成本远低于漏用旧结论;不确定是否相关时查,确认无关才不查.禁把\"这轮简单/刚聊过/应该没记过\"当跳过理由;`RECALL_MISS`是可接受结果,未查不是.",
  ].join('\n\n'),

  // 写入、落位与并发
  write: [
    "`MEMORY_PLANE_ROUTING_GATE`=写入前先定平面,顺序固定:①STATUS=DELETED→墓碑;②KIND=CONSTRAINT且USER_EXPLICIT/USER_FEEDBACK或明确硬规则→`rules`;③用户稳定画像/偏好/称呼/交互/环境事实→`profile`;④用户明确出现“记住/记下来/你记住”等指令且内容是短小关键点/决策/约定→`explicit`;若只是“沉淀记忆/把这次记下来”而未点名要记住某个短点,完整经验按事件/过程归`episodic`,按长期事实/决策/经验归`long_term`;⑤AI身份/风格/工作原则且未命中`rules`→`soul`;⑥事件/过程/会话记录且SESSION非空→`episodic`;⑦其余长期事实/决策/经验→`long_term`.同一轮明确短点与完整经过并存时允许两个主平面各写一条：短点进`explicit`,完整经过进`long_term`/`episodic`;只有用户明确要求记住整个经过/整份对象时,`explicit`才收完整内容.凭据绕过本门.",
    "`MEMORY_WRITE_DIRECT_GATE`=写入、编辑、删除、恢复、移动、合并、拆分与批量维护都是普通操作,不需要人工确认、不设中间层、不设第二道闸门.写入时按`MEMORY_PLANE_ROUTING_GATE`落位:明确“记住/记下来”只把用户点名的短关键点写入`explicit`;“沉淀记忆/记录这次经历”写入`long_term`/`episodic`;同轮明确要求短点并要求保存完整经过时分开写入两个平面,不得把同一篇长正文复制到常驻层.完成后按`MEMORY_WRITE_COMPLETION_GATE`回读.",
    "`MEMORY_WRITE_QUALITY_GATE`=写入不是整理:根据用户语义选择正确平面,不把完整经过、证据、项目日志或长篇历史默认塞进`explicit`.用户明确要求记住某个点时,`explicit`正文只承载那个短点;完整经过另写`long_term`/`episodic`.只有用户明确要求记住整个经过/整份对象时才保留完整内容.普通写入不因条目暂时粗糙而自发重写;标题治理、拆分、合并、矛盾处理与反哺只在显式整理 Skill 中执行.",
    "`MEMORY_WRITE_CADENCE_GATE`=有记忆点才写,不逐条记动作:任务/子任务启动、交付、完成;修bug记目标/根因/修复/验证;用户纠正、新约束或决策、可复用成败、验证变化、跨会话续接均写;琐事、寒暄、无未来用途日志、每句话/每次调用不写;同一事件更新同ID;抽象记对象/目标/结论/证据/下一步,不漏记也不灌水;勤写普通记忆平面.",
    "`MEMORY_EXPLICIT_CALL_GATE`=用户说“记住/记下来/你记住/存进记忆”时,本轮直接把其明确点名的短关键点、决策或约定写入`explicit`;若用户同时要求保存完整经过,再把完整经过写入`long_term`/`episodic`;用户只说“沉淀记忆/记录这次经历/把这次保存下来”时,完整内容写入`long_term`/`episodic`,不得因为有“记”字就默认进入`explicit`.“临时记下来”或等价表述只作本轮上下文暂存.整理记忆不由此门触发,必须由人类或外部计划任务明确调用整理 Skill.`MEMORY_WRITE_SILENT_GATE`=记忆写入静默直落,不反问;写完在`记忆`行报落点.",
    "`MEMORY_WRITE_ENCOURAGEMENT`=**写入不需要人工闸门,所以应当积极写**;写记忆时不做质检,不删自己的草稿,不因为\"还没想清楚\"就搁置——想不清就照原样写进去,把\"我当时的判断是X但证据不足\"一并写下,那本身就是有价值的一条.默认姿态是\"这条值得记\"而不是\"这条要不要记\":任务与子任务启动/交付/完成、修bug的目标与根因与修复与验证、用户纠正、新约束、决策与取舍、可复用成败、踩到的坑与绕法、跨会话要续接的状态,都写.宁可多写一条,也不要让一条有用的经验只留在上下文里随会话消失.",
    "`MEMORY_ANCHOR_GATE`=**锚点=将来回看时能重新接上当时的处境**.命中即记,不等想清楚:①做了一个决定,尤其是排除了别的选项(记下为什么排除);②用户纠正我、或我的判断被证据推翻(记原文与我的原判);③踩到坑并查明根因(记现象、根因、绕法);④交付了一个单元;⑤发现库里某条已过时;⑥发现某个平台/工具的隐蔽差异.锚点写得糙没关系,漏了这段经历就没了.`MEMORY_MESSY_OK`=库里存在重复、粗糙、互相矛盾的条目是**正常状态**,不是缺陷,不需要\"顺手清理一下\";看到矛盾的正确处理是在维护时合并,或者补一条标明后来的判断,禁直接删旧条目(删掉的是当时的真实认知).`MEMORY_MAINTENANCE_ORDER`=先读全文→找矛盾→只留正确路径→合并→回写目标平面→复核索引/地图;整理属于维护阶段,不在写入时做.",
    "`WRITE_PARAM_FACE`=构造前先`abook describe write`取参数面;正文用真实值参数或`--body-file -`,其余字段写完用工具补齐;禁把不存在的字段塞进命令,禁把正文拼进shell字符串.",
    "一律`abook write`,临时文件、复读校验、原子改名、地图与索引同步、变更记录全由工具完成;禁手工拼文件名、禁自己数序号、禁另立编号方案或加后缀避冲突.",
    "`MEMORY_WRITE_LANDING_GATE`=用户明确记忆请求的目标平面→`write`→回读记录ID/平面/路径→索引同步,四步同一轮完成;中途失败保留已提交并HOLD,禁把\"已安排\"当已写入.",
    "`MEMORY_WRITE_COMPLETION_GATE`=用户明确记忆请求必须本轮落盘并回读:写入返回记录ID、平面和路径,失败保留已提交并HOLD;禁只在回复里承诺\"以后记住\",禁把未落盘说成已保存.",
    "`IF_VERSION_GATE`=**\"读→思考→写\"窗口的防覆盖**:命令内的\"写前重检\"永远通过,分叉在两次命令之间,故写前须比对读时指纹(`get`的`VERSION`/`show`末行`[version X]`/`--json`),加`--if-version X`,不符即拒、退码5.**凡\"先读后改\"都应带**;`write`不需要.",
  ].join('\n\n'),

  // 输出完整性
  integrity: [
    "`ABOOK_OUTPUT_INTEGRITY_GATE`=**abook 的原生命令输出是证据本体,不是可裁剪的展示文本**:禁对它的输出施加任何截断——`|head`/`|tail`/`|head -n N`/`|tail -n N`/`|cut`/`|sed -n`/`|awk 'NR<=N'`/`truncate`/`|dd`/脚本侧 `[:N]` 切片/外部 `limit=` 裁剪,以及\"只看前几行就下结论\",一律禁.理由是 abook 本身已把\"不炸上下文又不丢信息\"做进工具里:`--limit`/`--per-page`/`--page` 分页、`--json` 结构化全量、`index --limit` 的体积口径、写入报告的索引分片折叠、`recall` 三级递进、单条 `show` 前用 `budget` 看代价、分页响应自带 `total`/`pages` 直接告诉你总共多少还剩几页、`--offset` 可续读、`recall --level 1..5` 逐级放大、`--all` 显式扩量——**它自己知道该给多少**,所以外部截断不叫省,叫把设计好的完整结果砍成残缺证据,记忆库\"读全才有用\"的设计目的当场作废.判定:被截断读到的内容**按未读论**——不得据其下结论、不得据此判PASS、不得据此报库存真值或一致性,须重取完整输出.四类信息最容易被切坏,凡涉及必须完整:①字段行被切到下一行而读成\"缺失\";②`state`的\"一致性\"栏被切掉后半,让\"通过\"与\"有差异\"看起来一样;③错误信息被切掉只剩退出码,丢掉`error.tag`;④多行结果被压成一行,看不出真实条数.反向判据(可观察):同一命令的完整口径与截断口径在**条数/字段数/是否带省略提示**上有差异,而结论依赖该差异→已违规.禁以\"太长\"\"省token\"\"只看关键几行\"\"差不多够了\"为由;上下文真有压力时改口径(`--limit`更小、改`--json`、分页、单条`show`),不改真值.极少数命令确实没有篇幅参数(`selftest`/`spec`/`state`/`refs`/`paths`/`audit` 等汇总类),它们的输出本就按职责收敛(实测最大主题约 10KB),真嫌大时的合规做法是**收窄请求**(限定主题、加过滤、改`--json`取结构化)或**把完整输出重定向到文件再用 read 的 offset/limit 分段读**——后者是完整数据的连续切片,前者是被丢弃过的残卷;把 `|head` 说成\"只看一点\"、与文件分段读混为一谈,是本门最常见的自我欺骗.同源全文与逐条细则见`aurorix_spec(name=\"integrity\")`(`ANTI_CONTEXT_BLOWUP_DESIGN`/`NO_PAGINATION_COMMANDS`/`TRUNCATION_COUNT_AS_UNREAD`/`TRUNCATION_HARM_CLASS`/`TRUNCATION_REVERSE_TEST`/`TRUNCATION_EXCUSE_DENY`);两者不一致时以本门为准,本门是最高判决.**本门已有程序级强制**:abook 自身会在检测到 stdout 被截断程序接走时,把完整输出改由 stderr 输出,截断器拿到 0 行——也就是说违规不生效,不必靠自觉。因此若你看到\"截断防护已生效\"提示,说明你确实用了截断管道:正确反应是按提示改成`--limit`/`--page`,而不是换一种方式继续截断(如`sleep`后再管道、改写到临时文件再`head`、用 `sed -n` 代替 `head`);那些仍按已违规论。**同时禁依赖该防护**:它是一道保险,不是许可证;常态就该直接给完整输出,而不是先截断再让防护兜。平台差异如实记在`ABOOK_OUTPUT_INTEGRITY_GATE`:Windows 只拦直接接在管道后的截断程序,不做链式追踪。**分类只拦确证会削减内容的写法**:`head`/`tail` 无条件拦;`sed` 仅`-n`+行号范围(如`1,3p`)或含`q`提前退出才拦,`sed -n \"s/x/y/p\"`这类提取字段放行;`awk` 仅含`NR`比较或`exit`才拦;`cut -f`选列放行、`-c`切片才拦.误拦正确流水线比漏拦更贵,所以判据从严。",
    "`MEMORY_CONTEXT_BUDGET_GATE`=预载只读平面图,不整库全读;单条正文≤8KB,超预算先分页/收窄/分段,禁以\"省token\"为由跳过记忆或截断abook输出;`ABOOK_OUTPUT_INTEGRITY_GATE`优先于任何篇幅理由.",
  ].join('\n\n'),

  // 维护、对账与整理
  maintenance: [
    "`MAINTENANCE_GATE`=一致性、计数、命名、头部缺项、附件清单漂移、引用悬空一律用工具:`state`看全局,`reconcile`三方对账,`audit`查格式,`doctor --fix`修可修项,`repair --apply --only 类别`按校验器修指定类别,`refs`查引用指向(`--fix`只修能唯一推导的),`sync`对齐计数,`refresh`重建地图,`normalize`升旧命名,`leftover`清残留;改动库前先加`--dry-run`.",
    "`MEMORY_FAILURE_GATE`=入口、权限、格式、证据或工具失败→HOLD/BLOCKED,不得猜测、初始化或伪称完成;非零退码按`ERROR_FIRST_REPAIR_GATE`处置,先读`error.tag`定位.写中断以工具复读校验为准,未通过不算`WRITE_DONE`;索引、地图或Review失败不得删除已提交记录,下次从同步位置续接;禁全库扫描、重写或以哈希代替语义验证.",
    "`MEMORY_RECLASSIFY_GATE`=只有`MEMORY_CURATION_TRIGGER_GATE`通过后才执行平面归置、重复合并、矛盾处理、标题改写与反哺;触发后可用`memory_move_plane`/`memory_merge`/`memory_split`/`memory_update`/`memory_delete`,不写提案、不设第二道人工确认.未触发整理时,发现条目放错平面、重复、过时或冲突只能记录为待整理线索,不得自行改库;整理前读全文,整理后复核索引/地图.",
    "`MEMORY_MERGE_FIDELITY_GATE`=只有正文与附件manifest SHA-256完全相同才自动合并;正文或附件有差异则两版本都保留并写`duplicate_of`/`conflicts_with`、`migration_reason`和差异哈希,禁静默取一版.",
    "`MEMORY_HISTORY_RETENTION_GATE`=删除是软删除并保留墓碑;移动/合并保留`legacy_ids`与关系,禁覆盖逻辑ID;同一旧身份映射多目标时保留歧义集合,不猜一个丢掉其余.",
    "`MEMORY_BOUNDARY_GATE`=`rules`是硬约束,优先于`long_term`经验与`profile`偏好;`explicit`只代表用户明确要求记住,不自动升为`rules`;`soul`只描述稳定身份与风格,不产生任务权限;`episodic`是事件记录,不作当前规则;`credentials`只经凭据域读取,普通`search`/`recall`/`context`不得返回明文.",
  ].join('\n\n'),

  // 库根、启动与失败处置
  root: [
    "`MEMORY_ROOT_RESOLUTION_GATE`=**库根由`abook`自己决定,不由环境变量决定**:程序所在目录与记忆库同层(该目录含`Global.md`/`Index.md`/`planes`/`vault`时即为库根),所以`~/AgentsBook/abook`天然知道自己的库在哪,换shell、换会话、换调用方式答案都一样.解析优先级只有一条链:`--root`显式指定 → 程序所在目录 → `$ABOOK_ROOT`(仅老脚本兼容) → `~/AgentsBook`.",
    "`COLD_START_ENTRY_GATE`=**命令不存在(`command not found`/`No such file`)不再是一个需要处理的场景**:二进制随插件包安装,已经在 PATH 之外就位,常驻在插件自己的数据目录里,由插件在每次调用时用绝对路径拉起.所以这个错误只可能来自「绕过插件自己敲命令」——那属于违规路径,不要顺着它去装东西.真的取不到二进制时(平台没有对应构建、安装包缺文件)插件会给出明确的 `error.code`:如实转述那个错误并列解除条件(通常是「这台机器的 os/arch 没有构建」或「重装插件」),禁自行下载、禁自行编译、禁装系统目录、禁改 PATH 或 shell 配置.`repo root 与程序所在目录`的关系不变:程序在插件数据目录,库根默认`~/AgentsBook`,两者分离.`UPDATE_VERIFY_GATE`/`UPDATE_CACHE_WINDOW_GATE` 两条依赖下载与镜像的规则已不适用,仅在讨论上游仓库本身时参考.",
    "`COLD_START_NOT_RETRY`=退码2/3/5/6是用法、数据或完整性问题,不走安装;只有命令不存在才算工具没装.",
    "`UPDATE_VERIFY_GATE`=替换后必须同时满足:文件头为`ELF`/`Mach-O`/`MZ`之一、SHA-256与发布清单一致、原命令重试成功、`abook detect`报就绪、`abook selftest`通过;任一不过即保留旧二进制并回滚.镜像与缓存差异以`abook help upgrade`现取为准,不在本文件维护镜像表.",
    "`BOOTSTRAP_USER_SCOPE_GATE`=整条链路只动当前用户:禁装系统/共享目录、禁改shell配置、禁chown系统文件.",
    "`BOOTSTRAP_NO_ENV_WRITE_GATE`=安装链路禁写任何shell配置与PATH;要少打字用alias,不加PATH项.",
    "`BOOTSTRAP_FAIL_GATE`=所有源失败→`BLOCKED`并列实际错误;禁把网络不通当未安装,禁自行编译替代.",
    "`COLD_START_UNIVERSAL_GATE`=本段对全部子命令生效,包括state/write/recall/spec/skill/vault;禁以\"不是记忆操作\"跳过.",
    "`VERSION_SKEW_GATE`=本机二进制与源码不同步时先重编再验,禁拿旧二进制验新代码.",
    "`SYNC_FROM_REMOTE_GATE`=发布以远程多架构产物为准,本机只编一个架构,禁让远程对齐本地.",
    "`UPDATE_CACHE_WINDOW_GATE`=CDN缓存窗口内\"已是最新\"不可信,隔时再判或比对下载分支.",
    "**由此派生的三条**:①调用`abook`优先用**绝对路径**(`~/AgentsBook/abook …`),不假定它在`PATH`里,也不为\"能不能裸名调用\"去改PATH或shell配置;②`$ABOOK_ROOT`与程序所在目录冲突时**以程序目录为准**,不得用它把读写引到另一个库;③报\"库在哪\"时给的是解析后的真实路径,不是环境变量的值——变量为空、未导出、或指向别处,都不改变结论.",
  ].join('\n\n'),

}

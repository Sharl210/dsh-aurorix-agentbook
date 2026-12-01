// 分层快照：把记忆库压成一段能进提示词的文本。
//
// 规则：常驻层（soul/profile/explicit）永久全量；其余按“平面基准 + 使用加成 -
// 时间衰减”排序，按名次分三档（全量正文 / 摘要 / 仅标题）。注入条数固定，
// 所以库再大也不会撑爆上下文；没进快照的原文都还在，用检索取回。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const RESIDENT_PLANES = ['soul', 'profile', 'explicit']
export const DECAY_PLANES = ['rules', 'long_term', 'episodic']

const PLANE_LABEL = {
  soul: 'soul 自身身份与工作原则',
  profile: 'profile 用户画像与环境事实',
  explicit: 'explicit 明确记住的短要点',
  rules: 'rules 硬约束',
  long_term: 'long_term 长期事实与经验',
  episodic: 'episodic 事件与过程',
}

// 排序基准：身份/规则/偏好在最前，经验其次，过程记录最轻。
const PLANE_BASE = { soul: 1000, rules: 900, profile: 800, explicit: 700, long_term: 300, episodic: 120 }

// 约束类永不完全淡出：最低保到摘要档，避免规则被排到只剩标题。
const PLANE_FLOOR = { rules: 'brief' }

const TIER_ORDER = { index: 0, brief: 1, full: 2 }

// 每步注入的记忆说明：只在装了本插件的环境里出现。
// 系统提示词里不再提记忆——没装插件的环境本就没有这个能力，不该被暗示。
export const DEFAULT_MANUAL = [
  "## 记忆库（Aurorix）",
  "",
  "你有一个跨会话的持久记忆库，由插件接好并每步注入。库根、二进制位置、安装状态都由插件持有，",
  "**你不需要知道它在哪、不需要确认装没装、不需要拼 shell、不需要 detect/version/install/upgrade**。",
  "",
  "### 每步自动到达",
  "",
  "每次模型调用前，插件会把**常驻层全量正文（soul / profile / explicit）+ 其余平面的分层视图**重新注入一份：",
  "rules / long_term / episodic 按重要度、使用频率与时间衰减排成全量正文 / 摘要 / 仅标题三档。",
  "这条注入**每步重发、不留在历史里**，所以对话被压缩之后它照样在，不需要谁重新触发，也不会因为轮次变多而失效。",
  "只列标题的条目原文都在库里，能检索回来——标题档列出的每一项都是可召回的。",
  "",
  "### 七个平面（写之前先定平面）",
  "",
  "- `soul` —— 你自己的稳定身份、行为风格与工作原则",
  "- `rules` —— 硬规则，优先级最高，普通经验不得覆盖",
  "- `profile` —— 用户的画像、偏好、称呼、交互方式与稳定环境事实",
  "- `explicit` —— 用户明确说「记住」的短关键点、决策或约定",
  "- `long_term` —— 长期事实、决策、可复用经验",
  "- `episodic` —— 按时间记的事件、过程、证据与会话经过",
  "- `credentials` —— 凭据保险箱，独立存放，走专用入口，不混进普通检索",
  "",
  "### 什么时候主动查（默认动作，不是可选项）",
  "",
  "**查记忆是本会话的默认动作：命中下面任一就直接调 `aurorix_recall`，不要先判断「值不值得查」。**",
  "检索一次几十毫秒，重复踩一次坑要花掉整轮；成本差着两个数量级，所以不确定时永远选查。",
  "",
  "必查清单：",
  "",
  "1. 动手之前——写盘、改代码、改配置、跑命令、构建、发版、迁移",
  "2. 用户提到「以前 / 上次 / 之前 / 记得 / 记过 / 我是不是说过」",
  "3. 遇到陌生的库、仓库、包、设备、接口、报错原文、陌生路径",
  "4. 上下文被压缩过，或这是跨会话/跨任务的续接",
  "5. 你正准备说「应该 / 大概 / 一般来说 / 我记得」的时候（这类措辞出现，说明你在凭印象答）",
  "6. 要写记忆之前（先查有没有同一条，避免重复开新条）",
  "",
  "路径固定三步：**看快照 → 按话题检索 → 读命中正文**。快照里只有标题的，原文在库里。",
  "",
  "禁把这几种说法当跳过理由——它们都不成立：",
  "",
  "- 「这轮很简单」：简单轮正是踩重复坑最多的地方",
  "- 「刚聊过」：刚聊过的是当前上下文，不是历史结论",
  "- 「我应该记得」：记得的是印象，库里的是原文，两者冲突时以库为准",
  "- 「先做完再查」：查完再做，比做完再返工便宜",
  "",
  "**做完一件有结论的事就顺手写一条**：不是因为用户要求，是因为下轮可能用得上。",
  "",
  "### 四个工具",
  "",
  "- **读**：`aurorix_recall` —— 按话题检索，可限定平面与条数。",
  "- **写**：`aurorix_remember` —— 按平面写入，写完回读记录 ID。",
  "- **任意命令 / 维护**：`aurorix_abook` —— argv 数组直传、不经 shell，能跑全部子命令。",
  "  例：`[\"state\"]`、`[\"doctor\"]`、`[\"reconcile\",\"--dry-run\"]`、`[\"memory\",\"list\",\"--plane\",\"rules\",\"--limit\",\"20\"]`。",
  "  命令面现取三层：`[\"capability\"]` 拿能力地图（按用途分组，含每组易错点与关键参数位），",
  "  `[\"describe\",\"<命令>\"]` 拿单条契约（用法、参数面、是否分页/支持 JSON），`[\"commands\"]` 拿全部命令名。",
  "  **禁凭名字猜命令**：`attach` 的真实子命令只有 list/add/get/rm/path/check，写 `attach sync` 会静默失败。",
  "  `[\"drift\"]` 核对地图与当前二进制有没有漂移，升级后端后先跑一次。",
  "- **规范 / 手册**：`aurorix_spec` 取 plan·ulw·security·compaction·magic·skill·attach·vault·stopbudget·integrity·ui·curation·maintenance·promote；",
  "  `aurorix_guide` 取本插件的完整手册（tools / preload / write / integrity / maintenance / root 六章）。",
  "",
  "### 写入规则",
  "",
  "- 用户说「记住 / 记下来」且是短关键点 → `explicit`",
  "- 完整经过、根因、可复用结论 → `long_term`",
  "- 单次事件与证据 → `episodic`",
  "- 用户稳定偏好、称呼、环境事实 → `profile`",
  "- 你自己的稳定行为原则 → `soul`",
  "- 硬性约束 → `rules`",
  "",
  "写入不需要任何人批准，直接写。**宁多写一条，也不要让有用的经验随会话消失。**",
  "值得记的：做了决定（尤其排除了别的选项，记下为什么排除）、被用户纠正、踩坑并查明根因、交付了一个单元、发现库里某条过时、踩到平台或工具的隐蔽差异。",
  "不值得记的：寒暄、无未来用途的过程日志。同一事件更新同一条，不要重复开新条。",
  "",
  "### 整理不是随手做的事",
  "",
  "库里有重复、粗糙、互相矛盾的条目是**正常状态**，不是缺陷。看到矛盾要么留着，要么在明确接到整理指令时合并，",
  "**不要顺手清理、不要自发拆分合并改标题**。整理只在人类明确要求、或外部计划任务明确发出整理指令时才启动。",
  "",
  "### 输出是证据本体",
  "",
  "`aurorix_abook` 返回的文本就是证据，不是可裁剪的展示。**禁截断**：不接 `head` / `tail` / `cut` / `sed -n 范围`，不做「只看前几行就下结论」。",
  "被截断读到的内容按**未读论**，不得据其下结论、判 PASS 或报真值。",
  "工具已强制：超过单次上限的输出会被**整份拒收**并给出分页建议，而不是切一半给你。有压力就改口径（`--limit` 更小、`--page`、`--json`、单条读），不改真值。",
  "",
  "### 失败时",
  "",
  "工具报失败 → 读原文修因，禁把「我记得没这功能」当理由。**禁自行安装、禁手工拼命令、禁改 PATH 或 shell 配置、禁自行编译替代。**",
  "确实缺能力时，说明缺哪一条、试过什么、错误原文是什么；说不出来就当没试过。",
  "",
  "### 完整手册",
  "",
  "上面是每步都在的硬约束。细节用 `aurorix_guide` 取：`{\"topic\":\"tools\"}` / `preload` / `write` / `integrity` / `maintenance` / `root`。不带参数返回章节目录。",
].join('\n')

export const DEFAULT_PROTOCOL = `## 记忆库（Aurorix 原生绑定）

本会话与本机记忆库直连，库根由插件配置固定。读用 \`aurorix_recall\`，写用 \`aurorix_remember\`。

**这一节是分层后的视图，不是全库。** 常驻层（soul / profile / explicit）永久全量；其余条目按重要度、最近使用和时间衰减排成三档：全量正文、摘要、仅标题。没进全量的条目原文都还在库里，用 \`aurorix_recall\` 按话题检索即可取回——标题档会列出所有可召回项，看到相关的就直接查。

**读**：命中主题时先检索取记录 ID，再读正文；不要凭印象代替实读。

**写**：用户说「记住 / 记下来」且内容是短小关键点时写 explicit；完整经过、根因、可复用结论写 long_term；单次事件与证据写 episodic。写完回读记录 ID。

**边界**：快照可能有滞后，条目可能过时；采用前核对正文里的版本与适用范围。本轮记忆处于关闭态时忽略本节。`

/** 字节安全截断：不留半个码点。 */
function clampBytes(text, limit) {
  if (Buffer.byteLength(text, 'utf8') <= limit) return text
  let bytes = 0
  let out = ''
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8')
    if (bytes + size > limit) break
    bytes += size
    out += char
  }
  return `${out}…`
}

/** 摘要取首段压成一行：保留“这条在讲什么”，丢掉细节。 */
function gistOf(content, limit) {
  const first = String(content || '').split(/\n\s*\n+/)[0] || ''
  const flat = first.replace(/\s+/g, ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

/** 小节标题：摘要档额外给出结构，让读者知道原文还剩什么。 */
function headingsOf(content) {
  return (String(content || '').match(/^#{1,3}\s+.+$/gm) || [])
    .map((line) => line.replace(/^#{1,3}\s+/, '').trim())
    .filter(Boolean)
}

function scoreOf(record, access, now, halfLifeDays, accessBoost) {
  const base = PLANE_BASE[record.plane] ?? 0
  const hits = access ? access.hits || 0 : 0
  const boost = Math.log1p(hits) * accessBoost
  const lastTouched = (access && access.lastTouched) || record.updated_at || record.created_at || now
  const days = Math.max(0, (now - lastTouched) / 86400)
  const decay = halfLifeDays > 0 ? 60 * (days / halfLifeDays) : 0
  return base + boost - decay
}

// 规则条数多、密度高，摘要短一点就够认出是哪条；其余平面给足上下文。
const BRIEF_CHARS_BY_PLANE = { rules: 70 }

function renderTier(record, tier, briefChars) {
  const limit = BRIEF_CHARS_BY_PLANE[record.plane] ?? briefChars
  const title = record.title || '(无标题)'
  const content = String(record.content || '').trim()
  if (tier === 'full') return `- 【${title}】${content}`
  if (tier === 'brief') {
    const gist = gistOf(content, limit)
    const heads = headingsOf(content)
    const structure = heads.length > 1 ? `\n  └ ${heads.slice(0, 5).join(' / ')}` : ''
    return `- 【${title}】${gist}${structure}`
  }
  return title
}

/** 热度状态：记录哪个 ID 被真正用过。只影响排序，不影响库。 */
export function createAccessStore(statePath) {
  let store = { version: 1, records: {} }
  let loadedFrom = ''

  const load = () => {
    if (loadedFrom === statePath) return store
    loadedFrom = statePath
    try {
      const parsed = JSON.parse(readFileSync(statePath, 'utf8'))
      if (parsed && typeof parsed.records === 'object' && parsed.records !== null) {
        store = { version: 1, records: parsed.records }
      }
    } catch {
      // 文件缺失或损坏就从空状态起步；库本身不受影响。
    }
    return store
  }

  const save = () => {
    try {
      mkdirSync(dirname(statePath), { recursive: true })
      const temp = `${statePath}.${process.pid}.tmp`
      writeFileSync(temp, JSON.stringify(store))
      renameSync(temp, statePath)
    } catch {
      // 落盘失败只影响热度累积，不影响本轮注入。
    }
  }

  return {
    records() {
      return load().records
    },
    /** 记录一次真实使用：这是“用过的记得住”的唯一来源。 */
    bump(ids) {
      if (!Array.isArray(ids) || ids.length === 0) return
      const current = load()
      const now = Math.floor(Date.now() / 1000)
      let changed = false
      for (const id of ids) {
        if (!id) continue
        const entry = current.records[id] || { hits: 0, lastTouched: now }
        entry.hits += 1
        entry.lastTouched = now
        current.records[id] = entry
        changed = true
      }
      if (changed) save()
    },
    path: statePath,
  }
}

export function resolveStatePath(explicit) {
  if (typeof explicit === 'string' && explicit !== '') return explicit
  const home = (process.env.DSH_HOME || '').trim() || join(process.env.HOME || '.', '.dsh')
  return join(home, 'cache', 'dsh-aurorix-agentbook', 'access.json')
}

/**
 * 读全库并压成快照文本。
 * @param {(plane: string) => Promise<{ ok: boolean, items?: object[], reason?: string }>} listPlane
 */
export async function buildSnapshot(listPlane, options = {}) {
  const {
    fullCount = 6,
    briefCount = 12,
    indexCount = 120,
    residentLimit = 40,
    briefChars = 140,
    decayHalfLifeDays = 30,
    accessBoost = 80,
    access = { records: () => ({}) },
  } = options

  const records = []
  for (const plane of [...RESIDENT_PLANES, ...DECAY_PLANES]) {
    const result = await listPlane(plane)
    if (!result?.ok) throw new Error(result?.reason || `${plane} 读取失败`)
    for (const item of result.items ?? []) {
      if (!item || item.status === 'deleted') continue
      records.push({
        id: item.id,
        plane,
        title: item.title,
        content: item.content,
        read_when: item.read_when,
        created_at: item.created_at,
        updated_at: item.updated_at,
      })
    }
  }

  const accessMap = access.records()
  const now = Math.floor(Date.now() / 1000)

  const resident = RESIDENT_PLANES.map((plane) => {
    const rows = records.filter((r) => r.plane === plane).slice(0, residentLimit)
    if (rows.length === 0) return ''
    const body = rows.map((r) => `- 【${r.title || '(无标题)'}】${String(r.content || '').trim()}`).join('\n')
    return `**${PLANE_LABEL[plane]}**（${rows.length} 条）\n${body}`
  }).filter(Boolean).join('\n\n')

  const decay = records
    .filter((r) => DECAY_PLANES.includes(r.plane))
    .map((r) => ({ record: r, score: scoreOf(r, accessMap[r.id], now, decayHalfLifeDays, accessBoost) }))
    .sort((a, b) => b.score - a.score)

  const tiers = new Map()
  decay.forEach((entry, index) => {
    let tier = index < fullCount ? 'full' : index < fullCount + briefCount ? 'brief' : 'index'
    const floor = PLANE_FLOOR[entry.record.plane]
    if (floor && TIER_ORDER[tier] < TIER_ORDER[floor]) tier = floor
    tiers.set(entry.record.id, tier)
  })

  const fullRows = []
  const briefByPlane = new Map()
  const indexByPlane = new Map()
  for (const entry of decay) {
    const tier = tiers.get(entry.record.id)
    const record = entry.record
    if (tier === 'full') fullRows.push(renderTier(record, 'full', briefChars))
    else if (tier === 'brief') {
      if (!briefByPlane.has(record.plane)) briefByPlane.set(record.plane, [])
      briefByPlane.get(record.plane).push(renderTier(record, 'brief', briefChars))
    } else {
      if (!indexByPlane.has(record.plane)) indexByPlane.set(record.plane, [])
      indexByPlane.get(record.plane).push(record.title || '(无标题)')
    }
  }

  const briefBlock = DECAY_PLANES
    .filter((plane) => briefByPlane.has(plane))
    .map((plane) => `**${PLANE_LABEL[plane]}**\n${briefByPlane.get(plane).join('\n')}`)
    .join('\n\n')

  const indexBlock = DECAY_PLANES
    .filter((plane) => indexByPlane.has(plane))
    .map((plane) => {
      const titles = indexByPlane.get(plane)
      const shown = titles.slice(0, indexCount)
      const rest = titles.length - shown.length
      return `**${PLANE_LABEL[plane]}**（${titles.length} 条）：${shown.join(' ｜ ')}${rest > 0 ? ` …另有 ${rest} 条` : ''}`
    })
    .join('\n')

  const parts = [
    '### 常驻层（永久全量：soul / profile / explicit）',
    resident,
    fullRows.length ? '### 活跃记忆（全量正文）' : '',
    fullRows.join('\n'),
    briefBlock ? '### 摘要（原文在库里，需要细节就检索）' : '',
    briefBlock,
    indexBlock ? '### 可召回索引（仅标题，用 aurorix_recall 取正文）' : '',
    indexBlock,
  ].filter((part) => part && part.length > 0)

  return {
    text: clampBytes(parts.join('\n\n'), options.maxContextBytes ?? 96000),
    stats: {
      total: records.length,
      resident: records.filter((r) => RESIDENT_PLANES.includes(r.plane)).length,
      full: fullRows.length,
      brief: [...tiers.values()].filter((t) => t === 'brief').length,
      index: [...tiers.values()].filter((t) => t === 'index').length,
    },
  }
}

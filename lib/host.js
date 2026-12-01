// 宿主层：提示词注入、工具、斜杠命令。
//
// 这一层和界面层共用同一个 backend，两边的读写都落到同一个 abook，
// 不会出现「界面里写的记录，提示词快照看不见」这种分叉。
//
// 每个服务都用 ctx.inject 软依赖：宿主没有 systemPrompt（或 tools、commands）
// 时，那一块就不装，其余部分照常工作，整个插件不会因此起不来。
import { spawn } from 'node:child_process'
import { delimiter, dirname } from 'node:path'
// 二进制真实存在的 attach 子命令只有这五个：sync/refs 是别处的命令，放这里会静默出错。
const ATTACH_ACTIONS = ['list', 'add', 'get', 'rm', 'path', 'check']
const describeCache = { at: 0, value: undefined }

/** 能力地图：可只取一组，也可取全部。 */
function capabilityFor(group) {
  const wanted = typeof group === 'string' ? group.trim() : ''
  if (wanted === '') return capabilityText()
  const hit = COMMAND_GROUPS.find((g) => g.title.includes(wanted) || wanted.includes(g.title.split('：')[0]))
  if (hit === undefined) {
    return `没有名为「${wanted}」的分组。可用：${COMMAND_GROUPS.map((g) => g.title).join(' / ')}`
  }
  const lines = hit.commands.map((c) => {
    const base = `- \`${c.name}\`：${c.what}`
    return c.args === undefined ? base : `${base}\n  用法：\`${c.args}\``
  })
  return [`**${hit.title}**`, hit.hint, lines.join('\n')].join('\n')
}

function sanitizeShellEnv(base, binDir, root) {
  const env = {}
  const blocked = /^(?:BASH_ENV|ENV|NODE_OPTIONS|PYTHONSTARTUP|RUBYOPT|PERL5OPT)$|(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|AUTH|PRIVATE[_-]?KEY|SIGNING[_-]?KEY)/i
  for (const [key, value] of Object.entries(base ?? {})) {
    if (blocked.test(key)) continue
    env[key] = value
  }
  if (binDir !== '') env.PATH = `${binDir}${delimiter}${base?.PATH ?? ''}`
  if (root !== '') env.ABOOK_ROOT = root
  return env
}

function detectShell() {
  if (process.platform !== 'win32') {
    return { kind: 'posix', name: 'bash', build: (c) => ['-c', c] }
  }
  if (typeof process.env.PSModulePath === 'string' && process.env.PSModulePath !== '') {
    return { kind: 'powershell', name: 'powershell', build: (c) => ['-NoProfile', '-NonInteractive', '-Command', c] }
  }
  const comspec = typeof process.env.ComSpec === 'string' ? process.env.ComSpec : 'cmd.exe'
  return { kind: 'cmd', name: comspec, build: (c) => ['/d', '/s', '/c', c] }
}
import {
  buildSnapshot,
  createAccessStore,
  DEFAULT_MANUAL,
  DEFAULT_PROTOCOL,
  resolveStatePath,
} from './snapshot.js'
import { GUIDE, GUIDE_INDEX } from './guide.js'
import { CURATION_MANUAL } from './curation.js'
import { COMMAND_GROUPS, capabilityText, describeAll, driftOf } from './capability.js'

/** 单次工具返回的正文上限：超了就拒收并给分页建议，不返回半截证据。 */
const RAW_LIMIT = 200 * 1024

/** 读配置；cordis 的 config 可能是普通对象，也可能是带 get() 的句柄。 */
function readConfig(config) {
  const get = (key, fallback) => {
    const value = config && config[key]
    return value && typeof value.get === 'function' ? value.get() : (value ?? fallback)
  }
  return {
    enabled: get('enabled', true),
    injectSection: get('injectSection', true),
    injectSnapshot: get('injectSnapshot', true),
    fullCount: Number(get('fullCount', 6)) || 6,
    briefCount: Number(get('briefCount', 12)) || 12,
    indexCount: Number(get('indexCount', 120)) || 120,
    residentLimit: Number(get('residentLimit', 40)) || 40,
    briefChars: Number(get('briefChars', 110)) || 110,
    decayHalfLifeDays: Number(get('decayHalfLifeDays', 30)),
    accessBoost: Number(get('accessBoost', 80)),
    maxContextBytes: Number(get('maxContextBytes', 96000)) || 96000,
    refreshMs: Number(get('refreshMs', 15000)) || 15000,
    toolEnabled: get('toolEnabled', true) !== false,
    commandEnabled: get('commandEnabled', true) !== false,
    statePath: String(get('statePath', '') || ''),
    protocol: String(get('protocol', '') || '') || DEFAULT_PROTOCOL,
    injectManual: get('injectManual', true) !== false,
    manual: String(get('manual', '') || '') || DEFAULT_MANUAL,
  }
}

export function planeWord(plane) {
  const labels = {
    soul: '自身原则', rules: '硬规则', profile: '用户画像',
    explicit: '明确要点', long_term: '长期事实', episodic: '事件记录',
  }
  return labels[plane] ?? plane
}

/**
 * @param {object} ctx 插件上下文
 * @param {{ backend: object|undefined, config: object, onWrote?: (record: object) => void }} deps
 */
export function attachHost(ctx, deps) {
  const backend = deps.backend
  const root = typeof backend?.root === 'string' ? backend.root : ''
  const cfg = () => readConfig(deps.config)
  const access = createAccessStore(resolveStatePath(cfg().statePath))

  const snapshot = {
    text: '',
    fetchedAt: 0,
    error: '',
    loading: false,
    stats: null,
  }
  let disposed = false
  let refreshTimer
  let lastAttempt = 0

  // 并发调用共享同一次刷新：用户点「刷新」时如果后台正好在跑，
  // 要等这一次的结果，而不是立刻返回「尚未读取」。
  let inflight

  const refresh = () => {
    if (inflight !== undefined) return inflight
    const current = cfg()
    if (disposed || !current.enabled || !current.injectSnapshot) return Promise.resolve()
    if (backend === undefined) {
      snapshot.error = '找不到 abook'
      return Promise.resolve()
    }
    snapshot.loading = true
    lastAttempt = Date.now()
    inflight = doRefresh(current).finally(() => {
      inflight = undefined
      snapshot.loading = false
    })
    return inflight
  }

  const doRefresh = async (current) => {
    try {
      const built = await buildSnapshot((plane) => backend.list(plane, { limit: 2000, full: true }), {
        fullCount: current.fullCount,
        briefCount: current.briefCount,
        indexCount: current.indexCount,
        residentLimit: current.residentLimit,
        briefChars: current.briefChars,
        decayHalfLifeDays: current.decayHalfLifeDays,
        accessBoost: current.accessBoost,
        maxContextBytes: current.maxContextBytes,
        access,
      })
      snapshot.text = built.text
      snapshot.stats = built.stats
      snapshot.error = ''
      snapshot.fetchedAt = Date.now()
    } catch (error) {
      snapshot.error = String(error?.message ?? error)
    }
  }

  const refreshIfStale = () => {
    const current = cfg()
    if (disposed || snapshot.loading) return
    const since = snapshot.fetchedAt || lastAttempt
    if (since && Date.now() - since < current.refreshMs) return
    void refresh()
  }

  const snapshotText = () => {
    const current = cfg()
    if (!current.enabled || !current.injectSnapshot) return ''
    if (snapshot.text) return snapshot.text
    if (snapshot.error) {
      return `### 记忆库状态\n读取失败：${snapshot.error}\n没有读到内容不等于库是空的；本轮用工具直接检索。`
    }
    return '### 记忆库状态\n首次读取尚未返回；本轮用工具直接检索，不要等快照。'
  }

  ctx.effect(() => {
    disposed = false
    return () => {
      disposed = true
      if (refreshTimer !== undefined) clearInterval(refreshTimer)
      refreshTimer = undefined
    }
  }, 'dsh-aurorix-agentbook host lifecycle')

  // 后台预热：首次读库放进定时器链路，不阻塞插件启动。
  if (backend !== undefined && cfg().injectSnapshot) {
    void refresh()
    const interval = Math.max(5000, cfg().refreshMs * 4)
    refreshTimer = setInterval(() => {
      if (!disposed) void refresh()
    }, interval)
    if (typeof refreshTimer.unref === 'function') refreshTimer.unref()
  }

  // ── 提示词：协议段落 + 分层快照 ──────────────────────────────────────
  ctx.inject(['systemPrompt'], (scope) => {
    scope.effect(() => {
      const offSection = cfg().injectSection
        ? scope.systemPrompt.section({
            name: 'aurorix-memory',
            order: 450,
            text: () => (cfg().enabled ? cfg().protocol : ''),
          })
        : undefined
      const offManual = cfg().injectManual
        ? scope.systemPrompt.section({
            name: 'aurorix-memory-manual',
            order: 449,
            text: () => (cfg().enabled ? cfg().manual : ''),
          })
        : undefined
      const offContext = cfg().injectSnapshot
        ? scope.systemPrompt.context({
            name: 'aurorix-memory-snapshot',
            order: 130,
            interpolate: false,
            text: () => {
              refreshIfStale()
              return snapshotText()
            },
          })
        : undefined
      return () => {
        for (const dispose of [offSection, offManual, offContext]) {
          try {
            if (typeof dispose === 'function') dispose()
          } catch {
            // 已随上下文销毁
          }
        }
      }
    }, 'dsh-aurorix-agentbook prompt')
  })

  // ── 工具：检索与写入 ────────────────────────────────────────────────
  ctx.inject(['tools'], (scope) => {
    if (!cfg().toolEnabled || backend === undefined) return

    const recall = scope.tools.register({
      name: 'aurorix_recall',
      description:
        '在记忆库按话题检索条目，返回平面、标题、记录 ID 与正文摘要。\n' +
        '**查记忆是本会话的默认动作，不是可选项。** 检索一次几十毫秒，重复踩一次坑要花掉一整轮——' +
        '成本差两个数量级，不确定时永远选查。\n' +
        '下面任一条命中就直接调，不要先判断「值不值得查」：\n' +
        '- 一开始动代码、改配置、跑构建、发版、写文件之前（上次踩过的坑就在库里）\n' +
        '- 用户提到「以前 / 上次 / 之前 / 记得 / 记过 / 我是不是说过」\n' +
        '- 遇到陌生的库、仓库、包、设备、接口、报错原文\n' +
        '- 用户说的东西和你的印象不一致，或你正准备说「应该 / 大概 / 一般来说」\n' +
        '- 上下文被压缩过，或这是跨会话续接\n' +
        '- 准备写记忆之前（先查有没有同一条，避免重复开新条）\n' +
        '禁把「这轮简单」「刚聊过」「我应该记得」当跳过理由：漏查的代价是重复踩坑，查一次的代价是一次工具调用。\n' +
        '检索词用话题词，不要用整句；推荐先广后窄：先一个词看面上有什么，再收窄。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索词或自然语言问题' },
          plane: { type: 'string', description: '限定平面：soul/rules/profile/explicit/long_term/episodic，省略为全部' },
          limit: { type: 'integer', description: '最多返回几条，默认 8' },
        },
        required: ['query'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { text: { type: 'string', description: '命中的条目列表' } },
          required: ['text'],
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const limit = Math.max(1, Math.min(50, Number(args.limit) || 8))
        const result = await backend.search(String(args.query || ''), limit)
        if (!result.ok) return { text: `检索失败：${result.reason}` }
        const items = args.plane
          ? result.items.filter((item) => item.plane === args.plane)
          : result.items
        if (items.length === 0) return { text: `未命中：${String(args.query || '')}` }
        access.bump(items.map((item) => item.id))
        const lines = items.map((item, index) => {
          const preview = String(item.preview || item.content || '').replace(/\s+/g, ' ').slice(0, 220)
          return `${index + 1}. [${item.plane || '?'}] ${item.title || '(无标题)'}\n   id=${item.id || '(无 ID)'}${preview ? `\n   ${preview}` : ''}`
        })
        return { text: lines.join('\n') }
      },
    })

    const remember = scope.tools.register({
      name: 'aurorix_remember',
      description:
        '向记忆库写入一条记录。**写入不需要批准，直接写**——宁多一条，不要让有用的经验随会话消失。\n' +
        '平面选择：\n' +
        '- `explicit` —— 用户明说「记住」的短关键点、约定、决策\n' +
        '- `long_term` —— 完整经过、根因、可复用结论、踩过的坑（最常用）\n' +
        '- `episodic` —— 单次事件、过程、证据\n' +
        '- `profile` —— 用户稳定偏好、称呼、环境事实\n' +
        '- `soul` —— 你自己的稳定行为原则\n' +
        '- `rules` —— 硬性约束\n' +
        '**这些时刻就该写，不要等用户提**：做了决定（尤其是排除了别的方案，把为什么排除也写进去）、' +
        '被用户纠正、踩坑并查明根因、交付完一个单元、发现库里某条已经过时、' +
        '发现平台或工具的隐蔽差异、用户表达了稳定偏好。\n' +
        '不值得写的：寒暄、没有未来用途的过程日志、能从代码直接读到的内容。\n' +
        '同一件事更新同一条（先 `aurorix_recall` 查有没有），不要重复开新条。',
      parameters: {
        type: 'object',
        properties: {
          plane: { type: 'string', description: '目标平面', enum: ['explicit', 'long_term', 'episodic', 'profile', 'soul', 'rules'] },
          title: { type: 'string', description: '标题，概括这条记忆在讲什么' },
          content: { type: 'string', description: '正文' },
          read_when: { type: 'string', description: '什么时候该读这条' },
        },
        required: ['plane', 'title', 'content'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', description: '写入后的记录 ID' },
            plane: { type: 'string', description: '落位平面' },
            text: { type: 'string', description: '可直接展示的回执' },
          },
          required: ['id', 'plane', 'text'],
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const result = await backend.write({
          plane: String(args.plane),
          title: String(args.title),
          body: String(args.content),
          readWhen: args.read_when ? String(args.read_when) : '',
        })
        if (!result.ok) return { id: '', plane: String(args.plane), text: `写入失败：${result.reason}` }
        const record = result.record ?? {}
        // 写完立刻让快照过期：下一轮就能看到这条。
        snapshot.fetchedAt = 0
        deps.onWrote?.(record)
        return {
          id: String(record.id || ''),
          plane: String(record.plane || args.plane),
          text: `已写入 ${String(record.plane || args.plane)}：${String(record.title || args.title)}（id=${String(record.id || '未知')}）`,
        }
      },
    })

    // 通用执行：abook 的全部子命令都能用，直传 argv、不经 shell。
    const runCmd = scope.tools.register({
      name: 'aurorix_abook',
      // 描述里给能力地图的入口，不给长清单：清单会过期，地图也有现取通道。
      description:
        '运行任意 abook 子命令。不经 shell，argv 直传；库根已由插件固定。' +
        '记不清某条命令怎么用就先 `["capability"]` 取能力地图（按用途分组，含每组易错点），' +
        '`["describe","<命令>"]` 取单条契约（用法、参数面、是否分页/支持 JSON），' +
        '`["commands"]` 取当前二进制的全部命令名。' +
        '常用：["state"] 看库状态、["memory","list","--plane","rules","--json"] 列记录、' +
        '["memory","write","--plane","long_term","--title","T","--stdin"] 写入（正文走 stdin）、' +
        '["attach","add","<记录>","<文件>"] 挂附件、["vault","ls"] 列凭据标识、["doctor"] 诊断。',
      parameters: {
        type: 'object',
        properties: {
          argv: {
            type: 'array',
            items: { type: 'string' },
            description:
              '命令与参数，逐项拆开。例：["state"]、["memory","list","--plane","rules","--limit","20"]、' +
              '["capability"]（取能力地图，不是真命令，由工具内部处理）。',
          },
          stdin: { type: 'string', description: '写进标准输入的内容（喂正文用）' },
          group: { type: 'string', description: '取能力地图时只显示某一组，如「附件」「维护」；省略给全部' },
        },
        required: ['argv'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            code: { type: 'integer', description: '退出码' },
            text: { type: 'string', description: '标准输出，失败时是错误原文' },
          },
          required: ['code', 'text'],
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        if (backend === undefined) {
          return { code: 127, text: '找不到 abook，记忆库不可用。确认 ~/AgentsBook/abook 存在，或在插件配置里填 abookPath。' }
        }
        // `capability` 不是 abook 的子命令，是插件的内置能力地图：
        // 直接调用会被 abook 判成未知命令，所以在这里先拦下来。
        const argv = Array.isArray(args.argv) ? args.argv.map((x) => String(x)) : []
        if (argv[0] === 'capability' || argv[0] === 'capabilities' || argv[0] === '地图') {
          return { code: 0, text: capabilityFor(args.group) }
        }
        if (argv[0] === 'drift' || argv[0] === '对账') {
          const described = await describeAll(backend, { cache: describeCache })
          const drift = driftOf(described)
          if (drift.ok !== true && drift.reason !== undefined) return { code: 2, text: `对账失败：${drift.reason}` }
          const lines = [
            `二进制：${described.names.length} 个命令`,
            `地图有、二进制没有：${drift.missing.length === 0 ? '无' : drift.missing.join(', ')}`,
            `二进制有、地图没写：${drift.uncovered.length === 0 ? '无' : drift.uncovered.join(', ')}`,
          ]
          return { code: drift.ok ? 0 : 3, text: lines.join('\n') }
        }
        const result = await backend.raw(args.argv, { stdin: args.stdin })
        if (result.ok === false && result.reason !== undefined) {
          return { code: 2, text: `拒绝执行：${result.reason}` }
        }
        const out = String(result.stdout ?? '')
        const err = String(result.stderr ?? '')
        // 超限就拒收：给半截文本会让人拿残缺证据下结论。
        if (Buffer.byteLength(out, 'utf8') > RAW_LIMIT) {
          return {
            code: result.code ?? 0,
            text: `输出 ${Math.round(Buffer.byteLength(out, 'utf8') / 1024)} KB，超过单次上限 200 KB，已拒收。改用 --limit / --page 分页，或加 --out 写到文件再读。`,
          }
        }
        const body = out.trim() === '' ? (err.trim() === '' ? '(无输出)' : err) : out
        return { code: result.code ?? 0, text: body }
      },
    })

    // 规范取回：不带参数给目录，带名字给全文。
    const spec = scope.tools.register({
      name: 'aurorix_spec',
      description: '取回记忆库的规范文档。不带 name 返回全部主题与字节数；带 name 返回该份全文（plan / ulw / security / compaction / magic / skill / attach / vault / stopbudget / integrity / ui / curation / maintenance / promote）。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '规范名；省略则列目录' },
        },
        required: [],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { text: { type: 'string', description: '目录或全文' } },
          required: ['text'],
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        if (backend === undefined) {
          return { text: '找不到 abook，取不了规范。确认 ~/AgentsBook/abook 存在。' }
        }
        const name = typeof args.name === 'string' ? args.name.trim() : ''
        const result = await backend.raw(name === '' ? ['spec'] : ['spec', name])
        if (result.ok === false && result.reason !== undefined) {
          return { text: `拒绝执行：${result.reason}` }
        }
        const out = String(result.stdout ?? '').trim()
        if (out === '') {
          const err = String(result.stderr ?? '').trim()
          return { text: err === '' ? `没有名为 ${name} 的规范。不带参数可看全部主题。` : err }
        }
        return { text: out }
      },
    })

    // Shell：整理记忆时得能跑 grep、管道、脚本，只给单个命令不够用。
    const SHELL = detectShell()
    const RAW_LIMIT = 200 * 1024
    const sh = scope.tools.register({
      name: 'aurorix_sh',
      description:
        '在本机 shell 里跑一条命令（bash -c）。能用管道、重定向、grep、sed、awk、jq、python 脚本——整理记忆时搜关键字、批量替换、统计都靠它。\n' +
        'abook 二进制归插件所有，不在系统 PATH 里：本工具只对这一条子进程前置 PATH，' +
        '所以在这里可以直接打 `abook ...`；系统别处（包括普通终端）没有它，也别去 PATH 里找或另装一份。\n' +
        '**唯一要记的坑**：abook 的输出不要接 head / tail / cut -c / sed -n 范围——它检测到截断会把整份结果丢弃。要控篇幅用 --limit / --page / --json；要加工就先重定向到文件，再用别的命令读那个文件。\n' +
        '输出超过 200KB 会被整份拒收并提示收窄，不会给你半截。\n' +
        `当前 shell：${SHELL.name}（${SHELL.kind}）。` +
        (SHELL.kind === 'posix'
          ? '按 bash 语法写：管道 |、重定向 >、grep/sed/awk 都能用。'
          : SHELL.kind === 'powershell'
            ? '按 PowerShell 语法写：管道传对象而不是文本，取字段用 Select-Object / Where-Object，没有 grep；路径用反斜杠或正斜杠都行。'
            : '按 cmd 语法写：可用 | 与 >，但没有 grep；复杂处理建议改用 node 或 python 脚本。'),
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '完整 shell 命令，原样交给 bash -c' },
          cwd: { type: 'string', description: '工作目录；省略则用进程当前目录' },
          timeout_ms: { type: 'integer', description: '超时毫秒，默认 30000，上限 300000' },
        },
        required: ['command'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            code: { type: 'integer', description: '退出码；超时是 -1' },
            stdout: { type: 'string' },
            stderr: { type: 'string' },
          },
          required: ['code', 'stdout', 'stderr'],
        },
        render: (_args, value) => {
          const parts = []
          if (value.stdout !== '') parts.push(value.stdout)
          if (value.stderr !== '') parts.push(`[stderr]\n${value.stderr}`)
          if (parts.length === 0) parts.push(`（无输出，退出码 ${value.code}）`)
          if (value.code !== 0) parts.push(`[exit code: ${value.code}]`)
          return [{ type: 'text', text: parts.join('\n') }]
        },
      },
      async execute(args) {
        const command = typeof args.command === 'string' ? args.command.trim() : ''
        if (command === '') return { code: 2, stdout: '', stderr: 'command 不能为空' }
        const timeout = Math.min(Math.max(Number(args.timeout_ms) || 30_000, 1_000), 300_000)
        const cwd = typeof args.cwd === 'string' && args.cwd !== '' ? args.cwd : undefined

        return await new Promise((resolve) => {
          // PATH 只对这个子进程前置，不动系统环境；这样无论哪个平台，`abook` 都能直接打。
          const binDir = typeof backend?.bin === 'string' && backend.bin !== '' ? dirname(backend.bin) : ''
          const env = sanitizeShellEnv(process.env, binDir, root)
          const child = spawn(SHELL.name, SHELL.build(command), { cwd, env })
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
            finish({ code: -1, stdout: out.join(''), stderr: `${Math.round(timeout / 1000)} 秒超时，已终止` })
          }, timeout)

          child.stdout.on('data', (c) => {
            bytes += c.length
            if (bytes > RAW_LIMIT) {
              try { child.kill('SIGKILL') } catch {}
              finish({ code: -1, stdout: '', stderr: `输出超过 200KB，整份拒收。收窄一下：加 --limit/--page，或者把结果重定向到文件再用 grep/read 分页看。` })
              return
            }
            out.push(c)
          })
          child.stderr.on('data', (c) => {
            if (err.length < 500) err.push(c)
          })
          child.on('error', (e) => finish({ code: -1, stdout: out.join(''), stderr: String(e?.message ?? e) }))
          child.on('close', (code) => finish({ code: code ?? -1, stdout: out.join(''), stderr: err.join('') }))
        })
      },
    })

    // 附件：记忆条目 = 文字域 + 文件域，这是文件域那一半。
    const attach = scope.tools.register({
      name: 'aurorix_attach',
      description:
        '给记忆条目挂附件（截图、录屏、原始日志、PDF、抓包、表格都算；纯文本也可以，只要它不是条目本体）。条目 = 文字域 + 文件域，附件放在 <条目>-refs/ 里。\n' +
        'list 列附件 / add 挂一个文件 / get 拿附件绝对路径（只返回路径，不搬字节）/ rm 删一个 / path 看附件目录 / sync 清单与磁盘对齐 / refs 检查正文里的引用有没有悬空。\n' +
        '默认复制，只有用户明确说「搬过去」才用 move；单个附件超过 50MB 必须带 force（用户讲过「你决定」就是授权）。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'add', 'get', 'rm', 'path', 'sync', 'refs'],
            description: 'list 列 / add 加 / get 取路径 / rm 删 / path 看目录 / sync 对齐清单与磁盘 / refs 查引用',
          },
          record: {
            type: 'string',
            description: '记录选择器：路径、文件名或记录 ID；action=sync 时传 --all 表示全库对齐',
          },
          file: { type: 'string', description: 'action=add 时要挂的文件绝对路径；action=get/rm 时是附件名' },
          name: { type: 'string', description: 'action=add 时给附件起个新名字，省略则用原文件名' },
          move: { type: 'boolean', description: '搬移而不是复制。只有用户明确说「搬过去」才用' },
          force: { type: 'boolean', description: '单个附件超过 50MB 时必须加，表示已获授权' },
        },
        required: ['action', 'record'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            text: { type: 'string', description: '命令的原样输出' },
          },
          required: ['ok', 'text'],
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const action = String(args.action ?? '').trim()
        const record = String(args.record ?? '').trim()
        if (action === '' || record === '') return { ok: false, text: 'action 与 record 都必须给。' }
        // action 落在 argv 的参数位上：不是白名单里的子命令就直接拒，别让 --help 之类被当成动作。
        if (!ATTACH_ACTIONS.includes(action)) {
          return { ok: false, text: `不支持的动作：${action}。可用：${ATTACH_ACTIONS.join(' / ')}` }
        }
        // 记录选择器与附件名以 - 开头会被 abook 当成选项解析，这里挡在调用之前。
        if (record.startsWith('-')) {
          return { ok: false, text: '记录标识不能以 - 开头（会被当成命令行选项）。' }
        }
        // 记录选择器也当路径用，含 .. 或绝对路径就会跑到库外面写附件目录。
        if (record.includes('..') || record.startsWith('/') || record.includes('\\')) {
          return { ok: false, text: '记录标识只能是记录 ID、文件名或库内相对路径，不能带 .. 或绝对路径。' }
        }

        const argv = ['attach', action, record]
        const file = typeof args.file === 'string' ? args.file.trim() : ''
        if (file !== '') argv.push(file)
        const name = typeof args.name === 'string' ? args.name.trim() : ''
        if (name !== '') argv.push('--name', name)
        if (args.move === true) argv.push('--move')
        if (args.force === true) argv.push('--force')

        const r = await backend.raw(argv)
        const text = String(r.stdout ?? '').trim() !== '' ? String(r.stdout).trim() : String(r.stderr ?? '').trim()
        return { ok: r.ok === true, text: text === '' ? '（没有输出）' : text }
      },
    })

    // 整理范式：只有真的要做「整理/瘦身/清理」这类作业时才用。
    const curate = scope.tools.register({
      name: 'aurorix_curate',
      description: '取「记忆库整理手册」：什么时候该整理、整理前三步通读、三阶段（常驻层减重 / 下三层梳理 / 提纯反哺）、具体命令、安全边界与验收清单。用户要求整理、瘦身、清理、合并记忆，或你判断该做一次维护时先取这份，不要凭印象动手。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { text: { type: 'string', description: '整理手册全文' } },
          required: ['text'],
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute() {
        return { text: CURATION_MANUAL }
      },
    })

    // 完整操作手册：把系统提示词里搬出来的门按章取回。
    const guide = scope.tools.register({
      name: 'aurorix_guide',
      description: '取记忆库插件的完整操作手册。不带 topic 返回章节目录；带 topic 返回该章全文（capability 能力地图 / cli 全量 CLI 用法 / tools 工具面与命令口径 / preload 预载与召回 / write 写入与并发 / integrity 输出完整性 / maintenance 维护与对账 / root 库根与失败处置）。这些是系统提示词里已被插件接管的约束原文。',
      parameters: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: '章节名；省略则列目录', enum: [...GUIDE_INDEX.map((x) => x.name)] },
        },
        required: [],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { text: { type: 'string', description: '目录或该章全文' } },
          required: ['text'],
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const topic = typeof args.topic === 'string' ? args.topic.trim() : ''
        if (topic === '') {
          const rows = GUIDE_INDEX.map((x) => `- ${x.name}：${x.title}（${Buffer.byteLength(GUIDE[x.name] ?? '', 'utf8')} 字节）`)
          return { text: ['记忆库操作手册目录（用 aurorix_guide(topic) 取全文）', ...rows].join('\n') }
        }
        const body = GUIDE[topic]
        if (body === undefined) {
          return { text: `没有名为 ${topic} 的章节。可用：${GUIDE_INDEX.map((x) => x.name).join(' / ')}` }
        }
        return { text: body }
      },
    })

    scope.effect(() => () => {
      for (const dispose of [recall, remember, runCmd, spec, guide, curate, attach, sh]) {
        try {
          if (typeof dispose === 'function') dispose()
        } catch {
          // 已随上下文销毁
        }
      }
    }, 'dsh-aurorix-agentbook tools')
  })

  // ── 斜杠命令 ────────────────────────────────────────────────────────
  ctx.inject(['commands'], (scope) => {
    if (!cfg().commandEnabled) return

    const statusText = () => {
      const current = cfg()
      const age = snapshot.fetchedAt ? `${Math.round((Date.now() - snapshot.fetchedAt) / 1000)} 秒前` : '尚未读取'
      const size = snapshot.text ? `${Buffer.byteLength(snapshot.text, 'utf8')} 字节` : '—'
      const lines = [
        `记忆库：${current.root || backend?.bin || '(自动定位)'}`,
        `快照：${age}，${size}`,
      ]
      if (snapshot.stats) {
        const s = snapshot.stats
        lines.push(`分层：常驻 ${s.resident} ｜ 全量 ${s.full} ｜ 摘要 ${s.brief} ｜ 索引 ${s.index} ｜ 库内共 ${s.total}`)
      }
      if (snapshot.error) lines.push(`错误：${snapshot.error}`)
      return lines.join('\n')
    }

    const memory = scope.commands.register({
      definitionId: 'dsh-aurorix-agentbook/memory',
      name: 'memory',
      description: '查看记忆库分层状态、强制刷新，或查看后端二进制信息',
      input: { hint: 'refresh | backend' },
      async handler(invocation) {
        const raw = String(invocation.rawInput || '').trim()
        if (raw === 'backend') {
          // 架构判定装错、下载了错误平台、或者根本没装——都从这里一眼看出来。
          let info
          try {
            await backend.ensure()
            info = { bin: backend.bin }
          } catch (err) {
            return { kind: 'error', text: `后端不可用（${err?.code ?? 'unknown'}）：${err?.message ?? err}` }
          }
          const r = await backend.raw(['version'])
          const out = String(r.stdout ?? '').trim()
          return {
            kind: r.ok ? 'success' : 'error',
            text: [`后端：${info.bin}`, out === '' ? `（version 无输出）${String(r.stderr ?? '').trim()}` : out].join('\n'),
          }
        }
        if (raw === 'refresh') {
          snapshot.fetchedAt = 0
          await refresh()
          return { kind: 'success', text: `已刷新。\n${statusText()}` }
        }
        if (raw.length > 0) return { kind: 'error', text: `用法：/memory [refresh|backend]\n\n${statusText()}` }
        return { kind: 'success', text: statusText() }
      },
    })

    const remember = scope.commands.register({
      definitionId: 'dsh-aurorix-agentbook/remember',
      name: 'remember',
      description: '把一句话写进记忆库的 explicit 平面',
      input: { hint: '要记住的一句话' },
      async handler(invocation) {
        const text = String(invocation.rawInput || '').trim()
        if (!text) return { kind: 'error', text: '用法：/remember <要记住的一句话>' }
        if (backend === undefined) return { kind: 'error', text: '找不到 abook，写不进去' }
        const title = text.length > 24 ? `${text.slice(0, 24)}…` : text
        const result = await backend.write({ plane: 'explicit', title, body: text, readWhen: '' })
        if (!result.ok) return { kind: 'error', text: `写入失败：${result.reason}` }
        snapshot.fetchedAt = 0
        const record = result.record ?? {}
        deps.onWrote?.(record)
        return { kind: 'success', text: `已写入 explicit：${title}（id=${String(record.id || '未知')}）` }
      },
    })

    const recall = scope.commands.register({
      definitionId: 'dsh-aurorix-agentbook/recall',
      name: 'recall',
      description: '在记忆库中按话题检索（命中的条目会升温）',
      input: { hint: '检索词' },
      async handler(invocation) {
        const query = String(invocation.rawInput || '').trim()
        if (!query) return { kind: 'error', text: '用法：/recall <检索词>' }
        if (backend === undefined) return { kind: 'error', text: '找不到 abook，查不了' }
        const result = await backend.search(query, 8)
        if (!result.ok) return { kind: 'error', text: `检索失败：${result.reason}` }
        if (result.items.length === 0) return { kind: 'success', text: `未命中：${query}` }
        access.bump(result.items.map((item) => item.id))
        const lines = result.items.map((item, index) => {
          const preview = String(item.preview || item.content || '').replace(/\s+/g, ' ').slice(0, 220)
          return `${index + 1}. [${item.plane || '?'}] ${item.title || '(无标题)'}\n   id=${item.id || '(无 ID)'}${preview ? `\n   ${preview}` : ''}`
        })
        return { kind: 'success', text: lines.join('\n') }
      },
    })

    scope.effect(() => () => {
      for (const dispose of [memory, remember, recall]) {
        try {
          if (typeof dispose === 'function') dispose()
        } catch {
          // 已随上下文销毁
        }
      }
    }, 'dsh-aurorix-agentbook commands')
  })

  return { refresh, snapshot: () => snapshot, access }
}

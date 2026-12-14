// Only the host's execute context establishes provenance. Never accept e.g.
// arguments.userMessage, an assistant paraphrase, or a role-only transcript.
const NONE = Object.freeze({ save: false, maintain: false, edit: false, delete: false, restore: false })
const permit = (action) => Object.freeze({ ...NONE, [action]: true })
const grants = new WeakMap()
const claimed = new WeakMap()
const scopes = new WeakMap()
// One live, successful preview per session. This is a reference to a fixed
// page, not permission to delete arbitrary records in a later message.
const pendingDeletes = new WeakMap()
const noScope = Object.freeze({ lowerOnly: true, single: true, planes: Object.freeze([]) })
const lower = Object.freeze(['rules', 'long_term', 'episodic'])
const upper = Object.freeze(['soul', 'profile', 'explicit'])
const planeNames = new Map([
  ['自身原则', 'soul'], ['用户画像', 'profile'], ['明确要点', 'explicit'], ['硬规则', 'rules'],
  ['长期记忆', 'long_term'], ['长期事实', 'long_term'], ['事件记录', 'episodic'], ['事件记忆', 'episodic'],
  ...[...upper, ...lower].map((name) => [name, name]),
])

/** Only an original resolveIntent result can provide a scope or message ID. */
export function scopeForIntent(intent) {
  return scopes.get(intent) ?? noScope
}

export function claimSingle(exec, intent) {
  const scope = scopes.get(intent)
  return !!(scope?.single || scope?.confirmPlan || scope?.count) && consume(exec, grants.get(intent))
}

// Match a request, not an occurrence of a keyword. In particular, don't strip
// quotes or code fences and then accidentally promote the enclosed example.
const framed = /[?？`<>「」『』“”‘’«»《》"\[\]{}\p{Cf}]|(?<![a-z])'|'(?![a-z])|~~~|^ {4}|^\t/iu
const discussion = /举例|例如|比如|示例|样例|例子|假如|假设|如果|只有|除非|我说记|引用|转述|这个词|这几个字|这两个字|这句话的意思|示范|演示|模拟|仅供|只读|只是|不是命令|只要?(?:分析|讨论|解释|看看|查看|查询|建议)/u
const question = /是什么意思|怎么|如何|为什么|是否|可不可以|能不能|记不记|记得吗|记住没|记了没|好不好|可否|行不行|对不对|[吗么呢嘛](?:[,。!]|谢谢|$)/u
const withdrawal = /(?:别|不|勿|没|无需|禁止|拒绝|暂缓|停下).{0,20}(?:记|写|存|入库|落盘|执行|操作|改|整理|删|清理|恢复|还原|附加|上传|挂到)|取消|算了|撤回|先等等|先别|不要了|稍后再|以后再|等会再|暂时不要|暂时别|不再需要/u
const transient = /(?:只|仅|临时|暂时).{0,10}(?:本轮|这轮|本次|这次|会话|对话|聊天|上下文|记住)|(?:这次|本轮|本次|本会话|这轮)(?:即可|就好|就行|有效|就够)/u
const otherPurpose = /提醒我|设个提醒|定时任务|计划任务|剪贴板|粘贴|复制|提示词|提示语|口令|关键词|触发词|自动(?:记|写|保存)|(?:到|进|在|入)(?:文件|日历|文档|笔记|备忘录|日志|日记|待办|清单|表格|代码|仓库)|(?:记住|记下)(?:按钮|功能|指令|命令|机制|文案|用法|力训练|是一个|是什么|两个字)/u
const englishDiscussion = /\b(?:example|sample|quote|quoted|unless|if|suppose|simulate|pretend|remind|never|not|don't|cancel|only|instead|question|means?|whatever|everything|whenever)\b|\bremember (?:when|why|what|where|how|who|whether|to)\b/i
const memorySoftware = /记忆(?:库)?(?:的)?(?:插件|代码|源码|程序|文档|文件|仓库|命令|工具|提示词|配置|设置|界面|面板|按钮|开关|逻辑|机制|功能|模块|系统|策略|规则说明|权限|接口|格式|测试|用例|脚本|版本|服务|模式|入口|路径|API|UI)/i

const operation = {
  maintain: '整理|梳理|维护|合并|精简|瘦身|去重|清理|归档',
  edit: '修改|更新|编辑|更正|修正|改写|调整|替换',
  delete: '删除|删掉|删去|删了|移除|清空|清除|忘掉|忘记|删',
  restore: '恢复|还原|撤销删除|找回已删除的',
}
const memory = '(?:长期|永久|个人)?记忆(?:库|条目|记录)?'
const existing = Object.entries(operation).map(([key, verbs]) => [key,
  new RegExp(`^(?:${verbs})(?:一下|下(?![三3]))?(.+)$`),
  new RegExp(`^(?:把|将)(.+?)(?:${verbs})(?:一下|掉)?$`),
])
const selector = '(?:[\\p{L}\\p{N}_-]{1,60}的|(?:上次|刚才|最近|最新|全部|所有|过期|重复|已删除|历史|旧)?(?:[这那上前一两三几]?[条些个]|[这那上前]一条|第\\d+条)?)'
const target = new RegExp(`^${selector}${memory}(?:[:#]?[a-z0-9_-]+|里的(?:这|那|第\\d+)条(?:记录|条目)|中的重复项)?$`, 'iu')
const destination = new RegExp(`^(?:把|将).+?(?:写入|加入|添加到|保存到|保存至|存入|存到|放入|记录到|记到|记入|记进|存进|录入)(?:我的|你的)?${memory}(?:里|中)?$`)
const explicitSave = new RegExp(`^(?:新增|添加|新建|保存|写入|加入|记入|存入|记录到|保存到|存到|记到|记进|存进|添加到)(?:一条|一条新的|这条|到)?${memory}(?:里|中)?(?:[:，,].+)?$`)

function directRequest(text) {
  if (typeof text !== 'string' || text.length > 8192 || framed.test(text)) return
  const line = text.normalize('NFKC').trim().replace(/[。!.]+$/u, '').trim()
  // Do not cherry-pick a line out of a pasted transcript, a list, or a
  // multi-command prompt. A line break immediately after a colon is fine.
  if (!line || framed.test(line) || /[\r\n\u2028\u2029]/u.test(line.replace(/: *\r?\n/u, ':'))) return
  const compact = line.replace(/\s+/gu, '')
  if (discussion.test(compact) || question.test(compact) || transient.test(compact)
    || otherPurpose.test(compact) || withdrawal.test(compact)
    || memorySoftware.test(compact) || englishDiscussion.test(line)) return
  const request = compact.replace(/^(?:请|麻烦|劳烦)?(?:你|您)?(?:帮我|给我|替我)?(?:现在|务必|一定要|一定|请)?/u, '').replace(/(?:吧|谢谢了|谢谢)$/u, '')
  return { line, request }
}

// Extract scope from the object of the verb, not replacement text or the model.
function objectScope(object, action, verb) {
  if (action === 'delete') {
    object = object.replace(/^(?:上面|刚才|刚刚|前面)的?(?=[这那一]条)/u, '')
    // 先识别受数量约束的对象，避免「把这两条记忆都删了」落到全层选择。
    object = object.replace(/(条(?:长期)?记忆(?:记录)?)(?:全部|都)$/u, '$1')
    const layerName = /^记忆库(?:里|中)?的?(soul|rules|profile|explicit|long_term|episodic)(?:层)?$/iu.exec(object)?.[1]?.toLowerCase()
    if (layerName) return { single: false, lowerOnly: lower.includes(layerName), planes: [layerName] }
    const identifier = /^(?:(长期)?记忆(?:库|条目|记录)?(?:ID(?=[:#]|M-))?[:#]?)?([a-z0-9_-]{1,160})$/iu.exec(object)
    if (identifier && (object.includes('记忆') || /^M-\d+-[a-f0-9]+$/i.test(object))) {
      return { single: true, recordId: identifier[2], lowerOnly: !!identifier[1], ...(identifier[1] && { planes: ['long_term'] }) }
    }
    const counted = /^(?:刚才|上面|前面|刚刚)?(?:的)?(?:这|那)?([一二两三四五六七八九十]|\d{1,2})条(长期)?记忆(?:记录)?$/u.exec(object)
    if (counted) {
      const count = Number(counted[1]) || '〇一二三四五六七八九十'.indexOf(counted[1].replace('两', '二'))
      if (count < 1) return
      return { single: count === 1, lowerOnly: !!counted[2], ...(counted[2] && { planes: ['long_term'] }), ...(count > 1 && { count, idsOnly: true }) }
    }
    if (/^(?:刚才|上面|前面|刚刚)?的?(?:这些|那些|这几条|那几条|几条)(?:长期)?记忆(?:记录)?$/u.test(object)) {
      const long = object.includes('长期记忆')
      return { single: false, idsOnly: true, lowerOnly: long, ...(long && { planes: ['long_term'] }) }
    }
    // “记忆库里所有的长期记忆” and “长期记忆全部” have the same scope.
    object = object.replace(/^记忆库[里中]的?(?=.+记忆)/u, '')
    const whole = /^(?:所有|全部)|(?:全部|都)$/u.test(object)
    if (whole) {
      object = object.replace(/^(?:所有|全部)的?/u, '').replace(/(?:全部|都)$/u, '')
      verb = '清空'
    }
    object = object.replace(/((?:层|面)的?)(?:所有|全部)的?记忆$/u, '$1记忆')
    const found = planeNames.get(object) ?? planeNames.get(object.replace(/^记忆库(?:里|中)?的?/u, '').replace(/的?记忆库?$/u, ''))
    if (found && object.includes('记忆')) {
      return { single: !verb.includes('清空') && !object.startsWith('记忆库'), lowerOnly: lower.includes(found), planes: [found] }
    }
  }
  const layer = /^(?:记忆库?的?)?([上下][三3](?:层|面)|常驻层|按需层)(?:的?(?:全部|所有)?记忆库?)?$/u.exec(object)?.[1]
  const singular = /(?:这条|那条|上一条|一条|第\d+条|记忆[:#]?[a-z0-9_-]+$)/iu.test(object)
  const bulk = action === 'maintain' || verb.includes('清空') || /^(?:所有|全部|这些|那些|几条)/u.test(object)
  const single = singular || !bulk
  if (layer && object.includes('记忆')) {
    const lowerOnly = /^(?:下|按需)/u.test(layer)
    return { single: action === 'delete' ? false : single, lowerOnly, planes: lowerOnly ? lower : upper }
  }
  if (/[上下][三3](?:层|面)|按需层|常驻层/u.test(object)) return
  const plane = planeNames.get(object) ?? planeNames.get(object.replace(/的?记忆库?$/u, ''))
  if (plane && object.includes('记忆')) return { lowerOnly: lower.includes(plane), single, planes: [plane] }
  if (!target.test(object)) return
  if (action === 'delete' && bulk && !/^(?:个人)?记忆库?$/u.test(object)) {
    const long = object.includes('长期记忆')
    return { single, lowerOnly: long, idsOnly: true, ...(long && { planes: ['long_term'] }) }
  }
  if (object.includes('长期记忆')) return { lowerOnly: true, single, planes: ['long_term'] }
  return { single, lowerOnly: false }
}

/** Classify one direct plain-text request. Ambiguity fails closed. */
export function classifyIntent(text) {
  return classify(text)
}

function classify(text, grant) {
  function scoped(action, scope) {
    const intent = permit(action)
    if (grant) {
      if (scope.planes) Object.freeze(scope.planes)
      scopes.set(intent, Object.freeze({ ...scope, messageId: grant.id }))
      if (scope.single || action === 'delete') grants.set(intent, grant)
    }
    return intent
  }
  const direct = directRequest(text)
  if (!direct || /附件|附加到|挂到|挂在/u.test(direct.request) || /\battach(?:ment)?s?\b/iu.test(direct.line)) return NONE
  const { line, request } = direct
  if (/^(?:please\s+)?(?:remember\b(?: that)?[,: ]+.+|(?:save|add|store) .+ (?:in|to) (?:your |my )?(?:long-term )?memory)$/i.test(line)) return permit('save')
  const move = /^(?:把|将)(.+?)(?:移动到|移到|迁移到|转移到|移入|迁到|移至)(.+)$/u.exec(request)
  if (move) {
    const moveTo = planeNames.get(move[2])
    const source = objectScope(move[1], 'move', request)
    if (!moveTo || !source || (source.planes?.length === 1 && source.planes.includes(moveTo))) return NONE
    return scoped('maintain', { ...source, single: !planeNames.has(move[1]) && source.single, moveTo })
  }
  for (const [action, verbFirst, objectFirst] of existing) {
    // Only the deletion grammar accepts these prefixes. Do not turn a quoted
    // permission, a question or “已授权但仍删不了” into a new instruction.
    const command = action === 'delete' ? deleteCommand(request) : request
    const object = verbFirst.exec(command)?.[1] ?? objectFirst.exec(command)?.[1]
    if (!object) continue
    const scope = objectScope(object, action, command.replace(object, ''))
    if (scope) return scoped(action, scope)
  }
  const edit = /^(?:把|将|修改|更新|更正)(.+?)(?:修改为|更新为|更正为|改成|改为|调整为|换成|[:,]).+$/u.exec(request)
  if (edit) {
    const scope = objectScope(edit[1], 'edit', '修改')
    if (scope) return scoped('edit', scope)
  }

  if (destination.test(request) || explicitSave.test(request) || /^(?:记住|记下来|记下|记一下)$/u.test(request)) return permit('save')
  const save = /^(?:长期|永久|牢牢)?(?:记住|记下来|记下|记一下|记一笔)(?:一下)?[:,]?(.+)$/u.exec(request)
  if (save && !/^(?:了|过|没|吗|呢|啥|什么|哪|谁|多久|几点|多少|的|这个字|这个词|是指|指的是|意味着|能|会|可以|要不要|还是|和|或者|后|以后再|在本次|在这轮|在当前|到本轮|到这轮)/u.test(save[1])
    && !/(?:记住|整理记忆|删除记忆|修改记忆|恢复记忆|有用|有效|有什么|到底|行不行|对不对|没有|了吗|了没)$/u.test(save[1])
    && /[\p{L}\p{N}]/u.test(save[1])) return permit('save')
  if (/^(?:把|将).+(?:记住|记下来|记下)$/u.test(request)
    || /^(?:以后请|以后用|今后请|我喜欢|我叫|我希望|我的偏好是).+[,。;](?:请)?(?:帮我|给我)?(?:记住|记下来|记下|记一下)$/u.test(request)
    || /^(?:这|那|刚才的|刚说的)(?:个|条|句话|件事|一点|些|段话|个偏好)[:,]?(?:请|你|帮我|给我|要)*(?:记住|记下来|记下|记一下)$/u.test(request)) return permit('save')
  return NONE
}

const deletionConsent = /^(?:我)?(?:现在|已经|已)?(?:明确|正式)?(?:确认|同意|允许|授权)(?:给你|你)?[,:]?/u
function deleteCommand(request) {
  if (/软删|回收站|可恢复|保留备份/u.test(request)) return ''
  return request.replace(deletionConsent, '')
    .replace(/^(?:我要|请|直接|立即|现在|可以|执行|帮我|给我|永久|彻底)+/u, '')
    .replace(/^((?:这条|那条|这些|那些)记忆)(?=(?:给我|直接|都)?删)/u, '把$1')
    .replace(/^(把|将)(.+?)(?:给我|直接|彻底|永久)+(?=删|清空)/u, '$1$2')
    .replace(/^(把|将)(.+?)(?:全部|都|全)(删了|删掉|删除|删|清空)$/u, '$1$2都删除')
    .replace(/^(把|将)((?:刚才|上面|前面|刚刚)?的?[这那一]条记忆)都删除$/u, '$1$2删除')
}

// Require both a memory target and an explicit attachment operation. In
// particular “删除这条记忆的附件” must never authorize deleting its parent.
function attachmentAction(text) {
  const direct = directRequest(text)
  if (!direct) return
  const { request } = direct
  const remove = /^(?:删除|移除|删掉)(.+?)的?(?:这[个份张]|那[个份张])?附件(?:[a-z0-9_.-]+)?$/iu.exec(request)
    ?? /^(?:把|将)(.+?)的?(?:这[个份张]|那[个份张])?附件(?:[a-z0-9_.-]+)?(?:删除|移除|删掉)$/iu.exec(request)
  if (remove && target.test(remove[1])) return 'rm'
  const add = /^(?:把|将)(?:这|那|刚才的|上面[的那]?)(?:张|个|份|段)?(?:截图|图片|照片|文件|文档|录屏|日志|表格|报告)(?:作为|当作|以)附件(?:保存到|存入|添加到|加到|挂到|附到|附加到|上传到|放到|绑定到)(.+)$/u.exec(request)
    ?? /^(?:给|为)(.+?)(?:添加|附加|挂|加上|上传)(?:一个|一份|这份|这个)?附件$/u.exec(request)
    ?? /^(?:把|将)(?:这|那)(?:张|个|份|段)?(?:截图|图片|照片|文件|附件|录屏|日志|报告)(?:挂到|附加到|附到)(.+)$/u.exec(request)
  if (add && target.test(add[1])) return 'add'
}

// A reminder has role=user too. Ignore presentation-only context; a new
// instruction source (including a schedule or an agent) ends the prior grant.
const contextKinds = new Set(['runtime-context', 'agent-instructions', 'time-context', 'skill-catalog',
  'model-selection', 'latest-reminder', 'repeat-tool-reminder', 'todo-reminder', 'tmux-context'])
const passive = (source) => contextKinds.has(source?.kind) && source.form !== 'relay' && source.form !== 'recall'

function eligible(exec) {
  const agent = exec?.agent
  const session = agent?.session
  const header = session?.header
  if (exec?.signal?.aborted !== false || !exec.callId || !exec.name || exec.parent
    || (exec.rootCallId && exec.rootCallId !== exec.callId)
    || agent?.status !== 'running' || !header?.id || header.id !== agent.id || session.id !== agent.id
    || header.origin === 'subagent' || header.delegationDepth || agent.options?.subagentDepth) return false
  // Fresh input can arrive between admission and tool execution. Never use a
  // queued message as a grant, nor keep an older grant alive over new input.
  return [agent.inbox?.nextTurn, agent.inbox?.nextStep].every((queue) =>
    Array.isArray(queue) && queue.every((message) => passive(message?.source)))
}

function currentMessage(events, exec) {
  const turnStart = events.findLastIndex((event) => event.type === 'turn/start')
  const turn = events[turnStart]?.data.turn
  if (!Number.isSafeInteger(turn) || turn < 1) return
  let step, message, call
  for (let i = turnStart + 1; i < events.length; i++) {
    const { type, data, surfaceOp, sourceEventSeqs } = events[i]
    if (type === 'turn/end' || type === 'session/end-seed' || type === 'subagent/descriptor') return
    if (type === 'step/start' || type === 'step/end') {
      if (data.turn !== turn || !Number.isSafeInteger(data.step) || data.step < 1) return
      step = type === 'step/start' ? data.step : undefined
      call = false
    } else if (type === 'user/message') {
      if (data.source?.kind === 'user') {
        if (!step || call || data.role !== 'user' || typeof data.id !== 'string' || !data.id
          || Object.keys(data.source).length !== 1 || surfaceOp !== 'append' || sourceEventSeqs) return
        message = data // Including a blank, question, negation or unrecognized request.
      } else if (!passive(data.source)) message = undefined
    } else if (type.startsWith('compaction/') || surfaceOp?.op === 'replace' && type !== 'system/message') {
      message = undefined
    } else if (type === 'tool/call' && data.callId === exec.callId) {
      if (!step || data.step !== step || data.turn !== turn || data.name !== exec.name) return
      call = true
    } else if (type === 'tool/result' && (data.message?.toolCallId === exec.callId || data.message?.source?.callId === exec.callId)) call = false
  }
  if (call && Array.isArray(message?.content)) return message
}

async function liveRequest(exec) {
  try {
    if (!eligible(exec)) return
    const { agent } = exec
    const { session } = agent
    const end = session.seq
    const boundary = agent.ctx?.get?.('agents')?.turnBoundaryOf?.(session)
    // Use the host's current turn projection. If unavailable, read a bounded
    // tail only: no turn/start in that tail means no authorization.
    const start = boundary ? boundary.openTurnStartSeq : Math.max(session.firstLiveSeq ?? 0, end - 512)
    if (!Number.isSafeInteger(end) || !Number.isSafeInteger(start) || start < (session.firstLiveSeq ?? 0) || start >= end) return
    // DSH 0.3 has an asynchronous reader; 0.2.2-rc.1 has only snapshotEvents.
    const events = typeof session.readEvents === 'function'
      ? await session.readEvents(start, end)
      : session.snapshotEvents(start, end)
    if (!Array.isArray(events) || events.length !== end - start || session.seq !== end || !eligible(exec)) return
    const message = currentMessage(events, exec)
    if (!message || claimed.get(session)?.has(message.id)) return
    const { content, id } = message
    const text = content.filter((part) => part.type === 'text')
    // A screenshot may accompany an explicit attachment request. Its name,
    // extracted text, pixels etc. are never interpreted as an instruction.
    if (text.length !== 1 || !content.every((part) => ['text', 'image', 'file'].includes(part.type))) return
    return { text: text[0].text, withMedia: content.length > 1, grant: { exec, session, end, id } }
  } catch {
    // Unavailable, malformed, or torn-down host: no authority. Do not include
    // private session data in the error path, nor fall back to model input.
    return undefined
  }
}

// Keep only the reference and log boundary. A confirmation never authorizes a
// new selection, another session or an action chosen by the model.
export function trackDeletePreview(intent, result) {
  const grant = grants.get(intent)
  if (!grant || !intent.delete || scopes.get(intent)?.confirmPlan) return
  const { session, end, id } = grant
  const previous = pendingDeletes.get(session)
  if (!result?.plan || result.apply || !result.ok) pendingDeletes.delete(session)
  else {
    const page = JSON.stringify(result.items.map(({ id, revision, plane }) => [id, revision, plane]))
    const ambiguous = previous?.id === id && (previous.ambiguous || previous.page !== page)
    pendingDeletes.set(session, { id, end, page, ambiguous, plan: result.plan, expires: Date.parse(result.expires_at), scope: scopes.get(intent) })
  }
}

async function confirmedDeletion(request) {
  const { grant } = request
  const { session, end, id, exec } = grant
  const pending = pendingDeletes.get(session)
  if (!pending || pending.id === id) return
  const direct = directRequest(request.text)
  if (!direct) return
  const command = deleteCommand(direct.request)
  const plain = /^(?:删除|删掉|删了|删|按原计划删除|按刚才的计划删除)$/u.test(command)
  const explicit = deletionConsent.test(direct.request) && /^(?:删除|删掉|删)(?:这条|那条|这些|那些|这批|本页|这一页)(?:记忆|记录)?$/u.test(command)
  if (!plain && !explicit) return
  // 失效的确认不能作为一次可任意另选 ID 的新指令重新解释。
  if (!(pending.expires > Date.now()) || pending.end >= end || pending.ambiguous
    || (/(?:这条|那条)/u.test(command) && !pending.scope.single)) return NONE
  // Check intervening host events even across turn boundaries. A cancellation
  // or a different instruction breaks adjacency, whether or not it used a tool.
  try {
    const events = typeof session.readEvents === 'function' ? await session.readEvents(pending.end, end) : session.snapshotEvents(pending.end, end)
    if (events.length !== end - pending.end || session.seq !== end || pendingDeletes.get(session) !== pending || !eligible(exec)) return NONE
    let confirmed = false
    for (const { type, data, surfaceOp } of events) {
      if (type.startsWith('compaction/') || type === 'session/end-seed' || type === 'subagent/descriptor'
        || (type === 'turn/end' && data.reason?.kind !== 'completed') || (surfaceOp?.op === 'replace' && type !== 'system/message')) return NONE
      if (type !== 'user/message' || passive(data.source)) continue
      if (confirmed || data.id !== id || data.source?.kind !== 'user') return NONE
      confirmed = true
    }
    if (!confirmed) return NONE
    const intent = permit('delete')
    scopes.set(intent, Object.freeze({ ...pending.scope, messageId: id, confirmPlan: pending.plan }))
    grants.set(intent, grant)
    return intent
  } catch { return NONE }
}

/** Re-evaluate immediately before a mutation. No session-wide permission cache. */
export async function resolveIntent(exec) {
  const request = await liveRequest(exec)
  if (!request || request.withMedia) return NONE
  if (exec.name === 'aurorix_batch') {
    const confirmed = await confirmedDeletion(request)
    if (confirmed) return confirmed
  }
  const intent = classify(request.text, request.grant)
  if (intent.save) grants.set(intent, request.grant)
  return intent
}

function consume(exec, grant) {
  try {
    if (!grant || grant.exec !== exec || !eligible(exec)) return false
    const { session, end, id } = grant
    if (exec.agent.session !== session || session.seq !== end) return false
    const used = claimed.get(session) ?? new Set()
    if (used.has(id)) return false
    // No await between check and claim. Never refund an ambiguous backend error.
    used.add(id)
    claimed.set(session, used)
    return true
  } catch {
    return false
  }
}

/** Claim one addition immediately before invoking the backend (never for a
 * preview). Only IDs are retained, for the lifetime of the live session. */
export function claimSave(exec, intent) {
  return intent?.save === true && consume(exec, grants.get(intent))
}

/** An attachment change has its own action-specific, single-use permission. */
export async function claimAttachment(exec, action) {
  if (action !== 'add' && action !== 'rm') return false
  const request = await liveRequest(exec)
  return !!request && action === attachmentAction(request.text) && consume(exec, request.grant)
}

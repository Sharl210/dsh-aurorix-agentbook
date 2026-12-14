// Model-facing query adapter. Only the backend and panel can issue arbitrary
// argv. New CLI commands and flags do not silently become model write paths.
const single = new Set(['state', 'stats', 'doctor', 'reconcile', 'commands', 'version', 'paths', 'describe', 'theme-members', 'themes'])
const memory = new Set(['list', 'read', 'search', 'panel-search', 'trash', 'context', 'paths', 'history', 'themes', 'theme-members', 'grep'])
const flags = new Set(['json', 'full', 'metadata-only', 'stdin', 'regex', 'help', 'all', 'exact', 'case-sensitive'])
const options = new Set(['plane', 'id', 'query', 'field', 'status', 'limit', 'offset', 'per-page', 'page', 'algorithm', 'input', 'rank', 'neighbors', 'similarity', 'cluster', 'kind', 'tag', 'entity', 'sort', 'since', 'until'])
const fail = text => ({ code: 2, text })
const denied = '仅支持只读查询。保存用 aurorix_remember；维护用 aurorix_batch；其他操作请使用面板。'

function allowed(argv) {
  const [cmd, sub] = argv
  const n = cmd === 'memory' ? (memory.has(sub) ? 2 : 0)
    : cmd === 'vault' ? (['ls', 'get', 'search'].includes(sub) ? 2 : 0)
      : single.has(cmd) ? 1 : 0
  if (!n) return false
  let i = n
  if (cmd === 'describe' || (cmd === 'vault' && sub === 'get')) {
    if (!argv[i] || argv[i].startsWith('-')) return false
    i++
  }
  for (; i < argv.length; i++) {
    const match = /^--([a-z-]+)(=.*)?$/s.exec(argv[i])
    if (!match) return false
    if (flags.has(match[1]) && !match[2]) continue
    if (!options.has(match[1])) return false
    if (!match[2] && (argv[++i] === undefined || argv[i].startsWith('-'))) return false
  }
  return true
}

export function short(value, n) {
  if (n === 0) return ''
  const points = Array.from(String(value ?? '').replace(/\s+/g, ' ').trim())
  return points.length > n ? points.slice(0, n).join('') + '…' : points.join('')
}

function project(row, full, args) {
  const { id, plane, revision, status, title, read_when, content } = row
  const item = { id, plane, revision, title }
  if (status && status !== 'active') item.status = status
  if (full) {
    if (read_when) item.read_when = read_when
    if (typeof content !== 'string') throw new Error('后端没有返回正文')
    const start = args.content_offset ?? 0, limit = args.content_limit ?? 8192
    const points = Array.from(content)
    if (!Number.isSafeInteger(start) || start < 0 || start > points.length || !Number.isSafeInteger(limit) || limit < 1 || limit > 24000) {
      throw new Error('正文偏移或长度无效，content_limit 范围 1–24000')
    }
    item.content = points.slice(start, start + limit).join('')
    if (start || points.length > limit) {
      item.content_offset = start
      item.content_total = points.length
      item.next_content_offset = start + limit < points.length ? start + limit : null
    }
  } else if (row.preview || content) item.preview = short(row.preview ?? content, 80)
  return item
}

export async function query(backend, argv, args) {
  if (!argv.length) return fail('argv 不能为空')
  if (argv.some(a => /^(?:--root|-r)(?:=|$)/.test(a))) return fail('不要自带 --root：库根由插件固定')
  if (!allowed(argv)) return fail(denied)
  const [cmd, sub] = argv
  const one = cmd === 'memory' && sub === 'read' && !argv.some(a => /^--field(?:=|$)/.test(a))
  const page = cmd === 'memory' && ['search', 'list', 'trash'].includes(sub)
  const compact = args.view !== 'raw' && (one || page)
  if ((args.content_offset != null || args.content_limit != null) && !(one && compact)) return fail('正文分段仅适用于精简模式的 memory read')
  argv = [...argv]
  if (compact && !argv.includes('--json')) argv.push('--json')
  if (compact && page && !argv.some(a => /^--(?:limit|per-page)(=|$)/.test(a))) argv.push('--limit', '8')
  const result = await backend.raw(argv, { stdin: args.stdin })
  const code = Number.isInteger(result.code) ? result.code : result.ok ? 0 : 2
  let text = String(result.stdout || result.stderr || result.reason || '(无输出)')
  if (result.ok && compact) {
    try {
      const data = result.json
      if (one) text = JSON.stringify(project(data, true, args))
      else {
        const { total, offset } = data
        if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(offset) || offset < 0 || offset > total ||
          !Array.isArray(data.items) || (!data.items.length && offset < total) || offset + data.items.length > total) {
          return fail('后端分页信息不完整，请核对插件内置后端。')
        }
        const items = data.items.map(row => project(row, argv.includes('--full'), { content_limit: 8192 }))
        text = JSON.stringify({ total, offset, items, ...(offset + items.length < total ? { next_offset: offset + items.length } : {}) })
      }
    } catch (error) { return fail(`无法生成精简结果：${error.message}。可用 view:raw。`) }
  }
  if (Buffer.byteLength(text) > 200 * 1024) {
    const advice = one ? '去掉 view:raw，用 content_offset、content_limit 分段读取正文。' : '减少 --limit 或收窄查询。'
    return { code: code || 4, text: `命令退出码 ${code}；输出超过 200KB，未交付。${advice}` }
  }
  return { code, text }
}

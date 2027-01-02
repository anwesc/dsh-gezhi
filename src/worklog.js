/**
 * 工作记录：把「这一轮干了什么」从工具调用里捡出来，攒成一条工作日志。
 *
 * 为什么要有它：记忆原来只有一条路——模型自己判断值得记，然后调 persona_remember。
 * 工作过程中（改文件、跑测试、查资料）这类「过程事实」模型通常不会特意去记，
 * 结果就是聊了很久、库里还是空的。这里改成：只要真的动了手，就自动留一笔。
 *
 * 采集点是宿主的 `tools/result`（一次工具调用结束），按会话攒在内存里，
 * 回合结束时融合成当天、当前仓库的一条 page（`worklog/<日期>/<仓库>`）。
 * 全是结构化的事实，不做语义推断，所以不花钱、也不会编。
 */

export const WORKLOG = {
  /** 少于这么多次「有意义的动作」就不记，避免每轮都冒一条 */
  minActions: 2,
  /** 一条日志最多列多少个动作 */
  maxActions: 12,
  /** 日志正文上限，超出时分段摘要并保留最近的详情 */
  maxContentChars: 2400,
  /** 裁剪后保留的尾部长度 */
  keepChars: 1800,
  /** 只读、检索、导出类工具不算「干了什么」 */
  ignored: new Set([
    'read',
    'ops_inspect_local_file',
    'ops_read_files',
    'ops_grep',
    'ops_glob',
    'glob',
    'grep',
    'list_subagent_models',
    'persona_state',
    'persona_recall',
    'persona_export',
    'persona_observe',
    'persona_remember',
  ]),
}

/**
 * 把用户配置或事件里存的局部 limits 补全成完整值。
 * 配置里通常只写了 enabled / minActions；少了上限字段会让裁剪变成不裁剪。
 */
export function worklogLimits(overrides) {
  const source = overrides && typeof overrides === 'object' ? overrides : {}
  const positive = (value, fallback) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback)
  const maxContentChars = positive(source.maxContentChars, WORKLOG.maxContentChars)
  const keepChars = Math.min(positive(source.keepChars, WORKLOG.keepChars), maxContentChars)
  return {
    ...WORKLOG,
    ...source,
    minActions: positive(source.minActions, WORKLOG.minActions),
    maxActions: positive(source.maxActions, WORKLOG.maxActions),
    maxContentChars,
    keepChars,
  }
}

function baseName(path) {
  const text = String(path ?? '').replace(/\\/g, '/')
  const parts = text.split('/').filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : ''
}

function clip(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

/** 工具参数可能是对象，也可能是原始 JSON 字符串（不同宿主的接缝不一样） */
function parseArgs(args) {
  if (typeof args === 'string') {
    try {
      return JSON.parse(args) ?? {}
    } catch {
      return {}
    }
  }
  return args && typeof args === 'object' ? args : {}
}

/** 一次工具调用 → 一句人话；不值得记的返回 null。 */
export function describeAction(name, args) {
  const tool = String(name ?? '')
  if (!tool || WORKLOG.ignored.has(tool)) return null
  const a = parseArgs(args)

  if (tool === 'apply_patch' || tool === 'ops_apply_patch') {
    const patch = String(a.input ?? a.patch ?? a.content ?? '')
    const files = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete|Move|Rename) File: (.+)$/gm)]
      .map((match) => baseName(match[1].trim()))
      .filter(Boolean)
    if (files.length > 1) return `改 ${files.length} 个文件`
    if (files.length === 1) return `改 ${files[0]}`
    return patch.trim() ? '改代码' : null
  }
  if (tool === 'write' || tool === 'edit' || tool === 'ops_write_file' || tool === 'ops_edit_file') {
    const file = baseName(a.file_path ?? a.path)
    return file ? `改 ${file}` : null
  }
  if (
    tool === 'ops_bash' ||
    tool === 'bash' ||
    tool === 'shell' ||
    tool === 'terminal' ||
    tool === 'pwsh' ||
    tool === 'powershell' ||
    tool === 'cmd'
  ) {
    const command = clip(a.command ?? a.script ?? a.description ?? '', 60)
    return command ? `跑 ${command}` : null
  }
  if (tool === 'web_fetch') {
    try {
      return `查 ${new URL(String(a.url)).hostname}`
    } catch {
      return '查网页'
    }
  }
  if (tool === 'web_search') {
    const query = Array.isArray(a.queries) ? a.queries[0] : a.query
    return query ? `搜 ${clip(query, 40)}` : '搜资料'
  }
  if (tool === 'subagent' || tool === 'subagent_fork') {
    return `派 ${clip(a.description ?? '子任务', 40)}`
  }
  if (tool === 'workflow') {
    return `跑工作流 ${clip(a.meta?.name ?? '', 40)}`.trim()
  }
  if (tool === 'schedule_create') return `排 ${clip(a.title ?? '定时任务', 40)}`
  return null
}

/** 按会话攒动作；回合结束时取走。 */
export function createWorklogBuffer(limits = WORKLOG) {
  const config = worklogLimits(limits)
  const byAgent = new Map()

  function ensure(agentId) {
    const key = String(agentId ?? '')
    if (!byAgent.has(key)) byAgent.set(key, [])
    return byAgent.get(key)
  }

  return {
    record(agentId, name, args) {
      if (!agentId) return
      const action = describeAction(name, args)
      if (!action) return
      const list = ensure(agentId)
      if (list[list.length - 1] === action) return // 同一个动作连着做，只记一次
      list.push(action)
      if (list.length > config.maxActions * 3) list.splice(0, list.length - config.maxActions * 3)
    },
    take(agentId) {
      const list = byAgent.get(String(agentId ?? ''))
      if (!list || list.length === 0) return []
      byAgent.delete(String(agentId ?? ''))
      return list
    },
    peek(agentId) {
      return byAgent.get(String(agentId ?? '')) ?? []
    },
    clear() {
      byAgent.clear()
    },
  }
}

/** 动作列表 → 一段日志（同一天里会往同一条 page 后面追加）。 */
export function buildWorklogSegment(actions, nowMs = Date.now(), limits = WORKLOG) {
  const config = worklogLimits(limits)
  const list = (actions ?? []).filter(Boolean)
  if (list.length === 0) return ''
  const shown = list.slice(-config.maxActions)
  const stamp = new Date(nowMs)
  const time = `${String(stamp.getHours()).padStart(2, '0')}:${String(stamp.getMinutes()).padStart(2, '0')}`
  const more = list.length > shown.length ? ` 等 ${list.length} 步` : ''
  return `- ${time} ${shown.join('；')}${more}`
}

// 每个阶段等距摘录首、中、尾的动作，不靠截断整段文本而只留下第一轮。
function stageExcerpt(lines, budget) {
  const count = Math.min(lines.length, Math.max(1, Math.floor(budget / 42)), 6)
  const width = Math.floor((budget - (count - 1) * 3) / count)
  return Array.from({ length: count }, (_, i) => {
    const index = count === 1 ? 0 : Math.round(i * (lines.length - 1) / (count - 1))
    return clip(lines[index].replace(/^- (\d\d:\d\d) /, '$1 '), width)
  }).join(' · ')
}

// v2 只对溢出的旧行做确定性摘录。早期留首批，中期滚动；不把摘要再次当成动作。
function stagedWorklog(text, { maxContentChars: cap, keepChars }) {
  if (cap < 2) return '…'.slice(0, cap)
  const lines = text.split('\n')
  const early = lines[0]?.startsWith('早期摘要：') ? lines.shift() : ''
  if (lines[0]?.startsWith('中期摘要：')) lines.shift()
  if (lines[0] === '…') lines.shift()
  const latest = lines.pop() ?? ''
  if (latest.length > cap) return clip(latest, cap)
  // keepChars 与总长相等时仍预留四分之一；最新一整行优先于摘要。
  const budget = Math.min(keepChars, Math.floor(cap * 0.75))
  let detail = latest
  while (lines.length && detail.length + lines.at(-1).length + 1 <= budget) {
    detail = `${lines.pop()}\n${detail}`
  }
  const room = cap - detail.length - 1
  if (room < 12 || !lines.length) return detail
  if (!early) return `早期摘要：${stageExcerpt(lines, room - 5)}\n${detail}`
  if (room < 32) return `${clip(early, room)}\n${detail}`
  const head = clip(early, Math.floor((room - 1) / 2))
  const middle = `中期摘要：${stageExcerpt(lines, room - head.length - 6)}`
  return `${head}\n${middle}\n${detail}`
}

/** 版本由写入事件决定；无版本的旧增量必须原样重放。 */
export function mergeWorklog(existing, segment, limits = WORKLOG, version = 1) {
  const config = worklogLimits(limits)
  const head = String(existing ?? '').trimEnd()
  const next = head ? `${head}\n${segment}` : segment
  if (next.length <= config.maxContentChars) return next
  if (version === 2) return stagedWorklog(next, config)
  const tail = next.slice(next.length - config.keepChars)
  const cut = tail.indexOf('\n')
  // 从半行中间切开就把那半行丢掉，保证每条记录都是一整行
  return `…\n${cut >= 0 ? tail.slice(cut + 1) : tail}`
}

/** 仓库名 / 目录名 → 能放进 path 的 slug（小写、只留字母数字和 -_）。 */
export function worklogSlug(text) {
  const slug = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return slug || 'workspace'
}

/**
 * 当天 + 当前目录 → 工作记录的 page 路径。
 * 传了工作区 id 就带 8 位后缀（不同机器/同名目录的仓库不互相追加）；
 * 不传保持旧格式，便于续写升级前的工作记录。
 */
export function worklogPath(cwd, nowMs = Date.now(), workspaceId) {
  const day = new Date(nowMs)
  const ymd = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
  const name = String(cwd ?? '').replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? ''
  const suffix = typeof workspaceId === 'string' && workspaceId ? `-${workspaceId.slice(0, 8)}` : ''
  return `worklog/${ymd}/${worklogSlug(name)}${suffix}`
}

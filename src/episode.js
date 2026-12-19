/**
 * 情节层（L1）：把连续对话切成「一段事」，而不是一条条消息。
 *
 * 为什么要有它：全量消息已经进了 journal，但一条消息本身没有上下文——
 * 「跑一下测试」「又是这个错」单看毫无意义，连起来才知道那是在调什么。
 * 情节就是这一层归纳：同一段连续对话 + 时间相近 + 话题没跑偏，合成一段。
 *
 * 它不存全文（全文在 message 事件里，靠 messageIds 关联），只存摘要和当时的情绪快照。
 * 真正的价值在后面：巩固/整理可以按段做，召回可以拿段当上下文，情绪也有地方挂。
 *
 * 切段规则刻意简单（不调模型、不做语义）：时间间隔、会话边界、词汇重叠。
 */

import { tokenize } from './indexer.js'
import { createHash } from 'node:crypto'
import { visibleEpisodeTitle } from './recallContext.js'
import { projectMatches } from './scope.js'

export const EPISODE = {
  /** 相邻两条消息隔这么久，就当换了新的一段 */
  gapMinutes: 20,
  /** 一段里至少几条消息才值得归纳（一问一答算两条） */
  minMessages: 2,
  /** 一段最多几条，超了强制断开，避免一整天的对话糊成一段 */
  maxMessages: 40,
  /** 相邻两条消息的词汇重叠低于这个比例就当换话题 */
  overlapThreshold: 0.12,
  /** 太短的消息不参与话题判断，避免「好」「嗯」把段落切碎 */
  minTokensForTopic: 4,
  titleChars: 60,
  gistChars: 120,
  gistTerms: 5,
}

function clip(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function sessionKey(sessionId) {
  return String(sessionId ?? 'default')
}

/** 两段话的词汇重叠率：交集 / 较小集合，短消息不吃亏。 */
export function overlapRatio(aTokens, bTokens) {
  const a = new Set(aTokens ?? [])
  const b = new Set(bTokens ?? [])
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const token of a) if (b.has(token)) shared += 1
  return shared / Math.min(a.size, b.size)
}

/** 下一条消息该不该另起一段。 */
export function shouldBreak(prev, next, limits = EPISODE) {
  if (!prev) return false
  if (String(prev.session ?? '') !== String(next.session ?? '')) return true
  const gap = Number(limits.gapMinutes ?? EPISODE.gapMinutes) * 60_000
  if (Number(next.lastAtMs) - Number(prev.lastAtMs) > gap) return true
  if ((prev.messageIds?.length ?? 0) >= (limits.maxMessages ?? EPISODE.maxMessages)) return true
  // 助手的话是对当前话题的回应，不拿它判断换没换话题：
  // 一问一答本来就会引入新词，用它们比重叠会把每轮都切成两段。
  if (next.role === 'assistant') return false
  // 两条都够长才比话题；短句继续挂在当前段上
  const shortA = (prev.tokens?.length ?? 0) < (limits.minTokensForTopic ?? EPISODE.minTokensForTopic)
  const shortB = (next.tokens?.length ?? 0) < (limits.minTokensForTopic ?? EPISODE.minTokensForTopic)
  if (shortA || shortB) return false
  return overlapRatio(prev.tokens, next.tokens) < (limits.overlapThreshold ?? EPISODE.overlapThreshold)
}

/** 段里最常见的几个词，当关键词用。 */
export function topTerms(texts, limit = EPISODE.gistTerms) {
  const counts = new Map()
  for (const text of texts ?? []) {
    for (const token of tokenize(text)) {
      if (token.length < 2) continue
      counts.set(token, (counts.get(token) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, Math.max(1, limit))
    .map(([token]) => token)
}

export function episodeId(startAtMs, session) {
  const stamp = new Date(startAtMs).toISOString().replace(/[-:T.]/g, '').slice(0, 14)
  const sid = String(session ?? 'default').replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'default'
  return `epi-${stamp}-${sid}`
}

/**
 * 把攒好的消息合成一段情节。
 * @param {{session:string, startAtMs:number, messages:Array<{id:string,role:string,text:string,atMs:number}>, mood?:object}} input
 */
export function buildEpisode(input, limits = EPISODE) {
  const messages = (input.messages ?? []).filter((message) => message?.text)
  if (messages.length === 0) return null
  const session = sessionKey(input.session)
  const startAtMs = Number(input.startAtMs ?? messages[0].atMs)
  const endAtMs = messages[messages.length - 1].atMs ?? startAtMs
  const userMessages = messages.filter((message) => message.role === 'user')
  const first = userMessages[0] ?? messages[0]
  const terms = topTerms(
    messages.map((message) => message.text),
    limits.gistTerms,
  )
  const mood = input.mood
  return {
    id: `${episodeId(startAtMs, session)}-${createHash('sha256').update(JSON.stringify([session, input.project, startAtMs, messages[0].id])).digest('hex').slice(0, 16)}`,
    project: input.project ?? null,
    session,
    startAt: new Date(startAtMs).toISOString(),
    endAt: new Date(endAtMs).toISOString(),
    messageIds: messages.map((message) => String(message.id ?? '')).filter(Boolean),
    turns: userMessages.length,
    title: clip(first.text, limits.titleChars),
    gist: clip(terms.join(' '), limits.gistChars),
    terms,
    mood: mood && typeof mood === 'object' ? { v: mood.v ?? 0, e: mood.e ?? 0, t: mood.t ?? 0 } : null,
  }
}

/**
 * 攒情节的缓冲：按会话开一段，条件满足时把上一段交出来。
 * 只用内存，不落盘——真正的落盘是 index.js 收到的 episode 事件。
 */
export function createEpisodeBuffer(limits = EPISODE) {
  const open = new Map()

  function finalize(state) {
    if (!state) return null
    if ((state.messageIds?.length ?? 0) < (limits.minMessages ?? EPISODE.minMessages)) return null
    return buildEpisode(
      {
        session: state.session,
        project: state.project,
        startAtMs: state.startAtMs,
        messages: state.messages,
        mood: state.mood,
      },
      limits,
    )
  }

  return {
    /** 收一条消息，返回「因此封段」的那段（没有就 null）。 */
    record(sessionId, message, mood) {
      const session = sessionKey(sessionId)
      const id = String(message?.id ?? '')
      const text = String(message?.text ?? '').trim()
      const atMs = Number(message?.atMs ?? Date.now())
      if (!text) return null
      const entry = { id, role: String(message?.role ?? 'user'), text, atMs }
      const current = open.get(session)
      if (!current || current.project !== message.project) {
        open.set(session, {
          session,
          project: message.project,
          startAtMs: atMs,
          lastAtMs: atMs,
          messageIds: id ? [id] : [],
          messages: [entry],
          tokens: tokenize(text),
          mood: mood ?? null,
        })
        return finalize(current)
      }
      const next = {
        session,
        role: String(message?.role ?? 'user'),
        lastAtMs: atMs,
        messageIds: current.messageIds,
        tokens: tokenize(text),
      }
      if (shouldBreak({ ...current, session }, next, limits)) {
        const closed = finalize(current)
        open.set(session, {
          session,
          project: message.project,
          startAtMs: atMs,
          lastAtMs: atMs,
          messageIds: id ? [id] : [],
          messages: [entry],
          tokens: tokenize(text),
          mood: mood ?? null,
        })
        return closed
      }
      current.lastAtMs = atMs
      current.messages.push(entry)
      if (id) current.messageIds.push(id)
      current.tokens = [...current.tokens, ...tokenize(text)]
      if (mood) current.mood = mood
      return null
    },
    /** 空闲封段：这一段离最后一条消息已经超过 gap，就当讲完了。 */
    flush(sessionId, nowMs = Date.now()) {
      const session = sessionKey(sessionId)
      const current = open.get(session)
      if (!current) return null
      const gap = Number(limits.gapMinutes ?? EPISODE.gapMinutes) * 60_000
      if (nowMs - current.lastAtMs <= gap) return null
      open.delete(session)
      return finalize(current)
    },
    /** 不管间隔，立刻把当前段交出来（进程退出、手动 flush 用）。 */
    take(sessionId) {
      const session = sessionKey(sessionId)
      const current = open.get(session)
      if (!current) return null
      open.delete(session)
      return finalize(current)
    },
    /** 对所有会话做一次空闲封段，返回封出来的段。 */
    flushAll(nowMs = Date.now()) {
      const closed = []
      for (const session of [...open.keys()]) {
        const done = this.flush(session, nowMs)
        if (done) closed.push(done)
      }
      return closed
    },
    pending(sessionId) {
      return open.get(sessionKey(sessionId)) ?? null
    },
    clear() {
      open.clear()
    },
  }
}

/** 一段情节 → 一行给人看的摘要。 */
export function episodeLine(episode) {
  if (!episode) return ''
  const when = new Date(Date.parse(episode.startAt)).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const mood = episode.mood ? ` · 心情 ${Math.round(episode.mood.v * 100)}/${Math.round(episode.mood.e * 100)}` : ''
  return `${when} ${episode.title}${mood}`
}

/** 「3 天前」这种相对时间，比绝对时间戳更适合塞进一句话里。 */
export function elapsedLabel(startAtMs, nowMs = Date.now()) {
  const ms = Math.max(0, Number(nowMs) - Number(startAtMs))
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  return days < 30 ? `${days} 天前` : `${Math.floor(days / 30)} 个月前`
}

/** state.episodes → 按开始时间倒序的数组，丢掉字段不全的。 */
export function episodeList(state, scope) {
  const all = Object.values(state?.episodes ?? {})
  return all
    .filter((episode) => episode && episode.id && Number.isFinite(Date.parse(episode.startAt)))
    .filter(item => !scope || (item.project ? projectMatches(item.project, scope.project) : Boolean(scope.session && item.session === scope.session)))
    .sort((a, b) => Date.parse(b.startAt) - Date.parse(a.startAt))
}

/**
 * 找「这句话聊到过的旧情节」。
 * 用情节的关键词和当前这句话比重叠率——不需要向量，便宜且够用。
 */
export function findEpisodes(state, cue, options = {}) {
  const limit = Math.max(1, Number(options.limit ?? 2))
  const minScore = Number(options.minScore ?? 0.34)
  const maxAgeDays = Number(options.maxAgeDays ?? 120)
  const tokens = tokenize(String(cue ?? ''))
  if (tokens.length === 0) return []
  const now = Number(options.nowMs ?? Date.now())
  const hits = []
  for (const episode of episodeList(state, options.scope)) {
    const age = now - Date.parse(episode.startAt)
    if (age > maxAgeDays * 86400000) continue
    const score = overlapRatio(episode.terms ?? [], tokens)
    if (score >= minScore) hits.push({ episode, score })
  }
  hits.sort((a, b) => b.score - a.score || Date.parse(b.episode.startAt) - Date.parse(a.episode.startAt))
  return hits.slice(0, limit).map((hit) => hit.episode)
}

/** 一句话交代：上次聊过什么、多久以前。 */
export function episodeRecallLine(episode, nowMs = Date.now()) {
  if (!episode) return ''
  const title = visibleEpisodeTitle(episode.title)
  const turns = Number(episode.turns ?? 0)
  const turnText = turns > 1 ? `，当时聊了 ${turns} 轮` : ''
  return `「${title}」（${elapsedLabel(Date.parse(episode.startAt), nowMs)}${turnText}）`
}

/** 一段话里有没有「还没完」的迹象：问句、待定、回头再看。 */
const OPEN_HINTS = /[？?]|待定|回头再|下次再|稍后|todo|待办/i

/**
 * 未闭环的段：结尾是个问题/待定，且之后没有接上同样话题的段。
 * 只当提醒用——判断错了最多是白提一次，不写任何数据。
 */
export function openLoops(state, options = {}) {
  const maxItems = Math.max(1, Number(options.maxItems ?? 2))
  const maxAgeDays = Number(options.maxAgeDays ?? 14)
  const minAgeMinutes = Number(options.minAgeMinutes ?? 30)
  const now = Number(options.nowMs ?? Date.now())
  const all = episodeList(state, options.scope)
  const candidates = all.filter((episode) => {
    const age = now - Date.parse(episode.startAt)
    if (age < minAgeMinutes * 60000 || age > maxAgeDays * 86400000) return false
    return OPEN_HINTS.test(`${episode.title ?? ''} ${episode.gist ?? ''}`)
  })
  const loops = []
  for (const episode of candidates) {
    const closed = all.some((later) => {
      if (Date.parse(later.startAt) <= Date.parse(episode.startAt)) return false
      return overlapRatio(later.terms ?? [], episode.terms ?? []) >= 0.3
    })
    if (!closed) loops.push(episode)
    if (loops.length >= maxItems) break
  }
  return loops
}

/** 轻提醒的一行：有件事还没接上。 */
export function loopLine(episode, nowMs = Date.now()) {
  if (!episode) return ''
  return `上次有件事没接上：「${clip(episode.title, 40)}」（${elapsedLabel(Date.parse(episode.startAt), nowMs)}）`
}

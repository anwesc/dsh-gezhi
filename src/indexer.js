/**
 * 对话索引：中文二元组字面检索，可选融合向量结果。自动注入前再按片段价值筛选。
 *
 * 索引不落盘：同一事件数组只追加，换机器、git pull 或乱序重放后重建。
 */

import { cueKind } from './recallContext.js'
import { projectMatches } from './scope.js'

export const INDEXER = {
  maxDocs: 3000,
  maxTextChars: 2000,
  maxLines: 2,
  minScore: 0.35,
  minSemanticScore: 0.65,
  snippetChars: 100,
}

const STOP_SINGLE = new Set('的了是在我你他她它也就都而不吗呢啊吧有和与或这那个上下来去说要会能可以很太更最没'.split(''))

/**
 * 中文按二元组切，英文/数字按词切；单字停用词丢掉。
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  const value = String(text ?? '').toLowerCase()
  const tokens = []
  // 英文与数字
  for (const word of value.match(/[a-z0-9_]{2,}/g) ?? []) tokens.push(word)
  // 中文连续段按二元组切
  for (const run of value.match(/[\u3400-\u9fff]+/g) ?? []) {
    if (run.length === 1) {
      if (!STOP_SINGLE.has(run)) tokens.push(run)
      continue
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      const pair = run.slice(i, i + 2)
      if (STOP_SINGLE.has(pair[0]) && STOP_SINGLE.has(pair[1])) continue
      tokens.push(pair)
    }
  }
  return tokens
}

/**
 * @param {Array<{id?:string, role?:string, text?:string, at?:string}>} messages
 * @param {{maxDocs?:number}} [options]
 */
export function buildIndex(messages = [], options = {}) {
  const maxDocs = Math.max(1, Math.floor(Number(options.maxDocs) || INDEXER.maxDocs))
  const index = { docs: [], df: new Map(), total: 0, avgLen: 1, lengthSum: 0, maxDocs }
  const recent = []
  for (let i = messages.length - 1; i >= 0 && recent.length < maxDocs; i--) {
    const message = messages[i]
    if (message?.kind && message.kind !== 'message') continue
    if (String(message?.text ?? '').trim()) recent.push([message, i])
  }
  for (const [message, i] of recent.reverse()) appendDoc(index, message, i)
  return index
}

function appendDoc(index, message, i) {
  const text = String(message.text ?? '').trim()
  if (!text) return
  const { docs, df } = index
  if (docs.length === index.maxDocs) {
    const old = docs.shift()
    index.lengthSum -= old.tokens.length
    for (const token of new Set(old.tokens)) {
      if (df.get(token) === 1) df.delete(token)
      else df.set(token, df.get(token) - 1)
    }
  }
  const tokens = tokenize(text)
  docs.push({ id: String(message.id ?? i), role: message.role === 'assistant' ? 'assistant' : 'user',
    text: text.slice(0, INDEXER.maxTextChars), at: message.at ?? null, tokens,
    project: message.project, session: message.session, lowInfo: cueKind(text) !== 'topic' })
  for (const token of new Set(tokens)) df.set(token, (df.get(token) ?? 0) + 1)
  index.lengthSum += tokens.length
  index.total = docs.length
  index.avgLen = Math.max(1, index.lengthSum / index.total)
}

export function createMessageIndex(options) {
  let source, index, cursor = 0
  return (events) => {
    if (source !== events || events.length < cursor) {
      index = buildIndex(events, options)
      source = events
    } else {
      for (let i = cursor; i < events.length; i++) {
        if (events[i].kind === 'message') appendDoc(index, events[i], i)
      }
    }
    cursor = events.length
    return index
  }
}

// 共享窗口与词频统计，只让当前项目的候选进入两路排名。无项目的旧消息只认原会话。
export function scopeIndex(index, project, session, excludeId) {
  const scoped = index.docs.filter(doc => !doc.lowInfo && (doc.project
    ? projectMatches(doc.project, project) : Boolean(session && doc.session === session)))
  // 本会话最近两个实质问题之后的回答通常仍在上下文中。「继续」不推进窗口。
  // 保留用户原话（当前主题本身除外），不误伤交错写入的其他会话。
  let start = scoped.length
  if (session) {
    let questions = 0
    for (let i = scoped.length - 1; i >= 0; i--) {
      if (scoped[i].session !== session || scoped[i].role !== 'user') continue
      start = i
      if (++questions === 2) break
    }
  }
  let recentExcluded = 0
  const docs = scoped.filter((doc, i) => {
    if (doc.id === excludeId) return false
    if (i < start || doc.session !== session || doc.role !== 'assistant') return true
    recentExcluded++
    return false
  })
  return { ...index, docs, recentExcluded }
}

/**
 * BM25 打分；只返回分数过线的文档。
 * @param {ReturnType<typeof buildIndex>} index
 * @param {string} query
 * @param {{limit?:number, minScore?:number, excludeId?:string}} [options]
 */
export function searchIndex(index, query, options = {}) {
  const limit = Math.max(1, Number(options.limit ?? 5))
  const minScore = Number(options.minScore ?? 0)
  const queryTokens = [...new Set(tokenize(query))]
  if (!index?.total || !queryTokens.length) return []

  const k1 = 1.2
  const b = 0.75
  const scored = []
  for (const doc of index.docs) {
    if (!doc.tokens.length || doc.id === options.excludeId) continue
    const tf = new Map()
    for (const token of doc.tokens) tf.set(token, (tf.get(token) ?? 0) + 1)
    let score = 0
    for (const token of queryTokens) {
      const freq = tf.get(token)
      if (!freq) continue
      const df = index.df.get(token) ?? 0
      const idf = Math.log(1 + (index.total - df + 0.5) / (df + 0.5))
      const norm = freq + k1 * (1 - b + (b * doc.tokens.length) / index.avgLen)
      score += (idf * (freq * (k1 + 1))) / norm
    }
    if (score >= minScore && score > 0) scored.push({ ...doc, score })
  }
  scored.sort((a, b2) => b2.score - a.score || String(b2.at).localeCompare(String(a.at)))
  return scored.slice(0, limit)
}

/** 从命中处截一小段，避免把整条消息塞进注入 */
export function snippet(text, query, maxChars = INDEXER.snippetChars) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (value.length <= maxChars) return value
  const tokens = tokenize(query).filter((token) => token.length >= 2)
  let at = -1
  for (const token of tokens) {
    at = value.toLowerCase().indexOf(token)
    if (at >= 0) break
  }
  if (at < 0) return `${value.slice(0, maxChars - 1)}…`
  const start = Math.max(0, at - Math.floor(maxChars / 3))
  const end = Math.min(value.length, start + maxChars)
  return `${start > 0 ? '…' : ''}${value.slice(start, end)}${end < value.length ? '…' : ''}`
}

/**
 * 混合召回：BM25 与向量各排各的，再用 RRF（ Reciprocal Rank Fusion，按名次给分）合并。
 * 纯向量对专有名词不敏感，纯字面又漏同义词，两路互补。
 */
export function fuseHits(index, bmHits = [], vectorHits = [], limit = INDEXER.maxLines) {
  const docs = new Map((index?.docs ?? []).map((doc) => [String(doc.id), doc]))
  const scores = new Map()
  const add = (id, rank) => {
    const key = String(id)
    if (!docs.has(key)) return
    scores.set(key, (scores.get(key) ?? 0) + 1 / (60 + rank + 1))
  }
  bmHits.forEach((hit, rank) => add(hit.id, rank))
  vectorHits.forEach((hit, rank) => add(hit.id, rank))
  return [...scores.entries()]
    .map(([id, score]) => ({ ...docs.get(id), score }))
    .sort((a, b) => b.score - a.score || String(b.at).localeCompare(String(a.at)))
    .slice(0, limit)
}

/**
 * 注入用的一段「相关对话」，没有命中返回 ''。
 * @param {ReturnType<typeof buildIndex>} index
 * @param {string} cue
 * @param {object} [config]
 * @param {{vectorHits?:Array, excludeId?:string}} [extra]
 */
export function recallLines(index, cue, config = {}, extra = {}) {
  return recallLinesDetailed(index, cue, config, extra).text
}

// 只对入围的可见片段做轻量判断，不把全文里没展示的结论算到片段头上。
function rankExcerpts(hits, cue, vectorHits, stepFollowUp) {
  const terms = new Set(tokenize(cue))
  const semantic = new Map(vectorHits.map(hit => [hit.id, hit.score]))
  const wantsSteps = stepFollowUp || /怎么|如何|操作|步骤|教程|复现|验证|测试流程|how to|steps/i.test(cue)
  const ranked = []
  for (const hit of hits) {
    if (hit.lowInfo) continue
    const excerpt = snippet(hit.text, cue)
    const matches = new Set(tokenize(excerpt).filter(term => terms.has(term)))
    const identifier = [...matches].some(term => /^[a-z][a-z0-9_]{2,}$/.test(term))
    // 长问题只重合一个常见二元组时，不能仅靠词频排名入选。短词和语义强匹配例外。
    const enoughWords = matches.size >= (terms.size >= 4 ? 2 : 1) || identifier
    if (!enoughWords && !(semantic.get(hit.id) >= INDEXER.minSemanticScore)) continue

    let weight = 1
    if (hit.role === 'assistant') {
      const conclusion = /结论|根因|原因是|决定|约定|采用|改为|实测|必须|因为|因此|取舍/.test(excerpt)
      const steps = /依次发送|按顺序发送|按以下步骤|操作步骤|重启后.{0,24}发送|第[一二三]步[：:]/.test(excerpt)
      const progress = /^(?:…|老大[，, ]*)?(?:我(?:先|会|再|去|现在|接下来|正在)|接下来我|正在(?:检查|核对|运行))/.test(excerpt)
      if (!conclusion && (progress || (steps && !wantsSteps))) continue
      if (steps) weight = wantsSteps ? 1.2 : 0.7
      else if (conclusion) weight = 1.25
    }
    ranked.push({ hit, excerpt, score: hit.score * weight })
  }
  return ranked.sort((a, b) => b.score - a.score)
}

export function recallLinesDetailed(index, cue, config = {}, extra = {}) {
  const empty = {
    text: '', candidates: 0, bmHits: 0, vectorHits: 0, deduped: 0, finalHits: 0,
    recentExcluded: index?.recentExcluded ?? 0, lowValue: 0, weakVectors: 0,
  }
  if (config.recallEnabled === false || cueKind(cue) !== 'topic') return empty
  const limit = Math.max(0, Number(config.recallMaxLines ?? INDEXER.maxLines))
  if (!limit) return empty
  const bmHits = searchIndex(index, cue, { limit: Math.max(limit * 3, 8), minScore: INDEXER.minScore, excludeId: extra.excludeId })
  const vectorHits = Array.isArray(extra.vectorHits) ? extra.vectorHits.filter((hit) => hit.id !== extra.excludeId) : []
  const supported = vectorHits.filter(hit => hit.score >= INDEXER.minSemanticScore)
  const hits = supported.length ? fuseHits(index, bmHits, supported, bmHits.length + supported.length) : bmHits
  const ranked = rankExcerpts(hits, cue, supported, extra.wantsSteps)
  const result = { ...empty, candidates: index?.docs.length ?? 0, bmHits: bmHits.length, vectorHits: vectorHits.length }
  result.lowValue = hits.length - ranked.length
  result.weakVectors = vectorHits.length - supported.length
  const seen = []
  const lines = []
  for (const { hit, excerpt } of ranked) {
    const key = excerpt.normalize('NFKC').toLowerCase().replace(/[\s，,。!！]+/gu, '')
    if (seen.some(prev => similarExcerpt(prev, key))) { result.deduped += 1; continue }
    if (extra.acceptHistory && !extra.acceptHistory(excerpt)) continue
    seen.push(key)
    lines.push(`- ${hit.role === 'user' ? '你' : '我'}：${excerpt}`)
    if (lines.length >= limit) break
  }
  result.finalHits = lines.length
  result.text = lines.length ? `【相关】你这句话，以前的对话里提过：\n${lines.join('\n')}` : ''
  return result
}

// 短片段只合并完全相同的内容；不同版本号、标识符或否定词不要合并。
function similarExcerpt(a, b) {
  if (a === b) return true
  if (Math.min(a.length, b.length) < 12) return false
  const markers = s => (s.match(/[a-z0-9_.+-]+|不|未|没|无|禁|否/g) ?? []).join('|')
  if (markers(a) !== markers(b)) return false
  const left = new Set(tokenize(a))
  const right = new Set(tokenize(b))
  let shared = 0
  for (const token of left) if (right.has(token)) shared++
  return shared >= 6 && 2 * shared / (left.size + right.size) >= 0.9
}

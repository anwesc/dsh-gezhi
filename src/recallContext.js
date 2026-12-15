import { createHash } from 'node:crypto'

// 不持有宿主 Session；限制长期运行时保留的临时查询数量。
export function createRecallContexts() {
  const entries = new Map()
  function context(session) {
    const key = session?.header?.id ?? session?.id ?? null
    const entry = entries.get(key) ?? {
      query: { text: '' }, pendingNudge: null, nudgedKeys: new Set(), lastNudgeAt: 0, nudgeCount: 0,
      turn: 0, debug: null, previousDebug: null,
    }
    entries.delete(key)
    entries.set(key, entry)
    if (entries.size > 256) entries.delete(entries.keys().next().value)
    return entry
  }
  // 只读，不创建条目或改变淘汰顺序。目录未知时仅允许查看自身。
  context.peek = id => entries.get(id ?? null)
  context.readDebug = (caller, target = caller, previous = false) => {
    if (!caller || !target) return null
    const entry = entries.get(target)
    const snapshot = previous ? entry?.previousDebug : entry?.debug
    if (!snapshot || (target !== caller && (!snapshot.project || snapshot.project !== entries.get(caller)?.project))) return null
    return snapshot
  }
  return context
}

// 仅匹配完整短句。不能用 startsWith：「接下来怎么做蓝牙测试」有自己的检索主题。
function cueIntent(text) {
  const key = String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s,。.!、]+/gu, '')
  if (!key || /^(?:好[的啊吧]?|可以|行|嗯+|收到|明白了?|谢谢|ok|okay)$/.test(key)) return 'ack'
  const followUp = key.replace(/\?+$/, '')
    .replace(/^(?:好的?|可以|行|ok)?(?:那就|那么|那)?(?:请)?(?:当前插件|这个插件)?/, '')
  if (/^(?:继续(?:下一步|下去)?|下一步|接下来|然后|接着来|goon|continue)(?:吧|呢)?$/.test(followUp)) return 'continue'
  if (/^(?:接下来|下一步|然后|接着)?(?:应该|该|要)?(?:(?:怎么|如何)(?:做|操作|处理|验证|测试|继续|推进)|做什么|做啥)(?:呢|啊)?$/.test(followUp)) return 'steps'
  return 'topic'
}

export function cueKind(text) {
  const intent = cueIntent(text)
  return intent === 'steps' ? 'continue' : intent
}

export function beginQuery(entry, text, messageId, embedder, onError, project) {
  const intent = cueIntent(text)
  // 步骤意图只影响本轮排序，不修改共享的主题对象。
  entry.wantsSteps = intent === 'steps'
  const kind = entry.wantsSteps ? 'continue' : intent
  // 只在用户发下一条消息时结算。宿主同轮多次组装时，使用最后一次裁剪后的结果。
  if (entry.topic && kind !== 'topic' && entry.project === project) {
    const shown = entry.topic.shown
    for (const key of entry.pendingShown ?? []) shown.add(key)
    while (shown.size > 64) shown.delete(shown.values().next().value)
  }
  entry.pendingShown = []
  if (entry.project !== project) {
    entry.topic = null
    entry.debug = null
  }
  entry.project = project
  entry.kind = kind
  entry.turn += 1
  entry.previousDebug = entry.debug
  entry.debug = null
  if (kind !== 'topic') {
    // 复用原主题的消息 ID 和进行中的向量请求，不把原问题召回给自己。
    entry.query = kind === 'continue' && entry.topic ? entry.topic : { text: '' }
    return entry.query
  }
  // 每次替换对象；即使连续两句相同，旧请求也只能写回自己的对象。
  const query = { text: String(text ?? '').slice(0, 400), messageId, vector: null, turn: entry.turn, shown: new Set() }
  entry.query = query
  entry.topic = query
  if (embedder && query.text) {
    embedder.embed([query.text]).then(([vec]) => { query.vector = vec ?? null }).catch(onError)
  }
  return query
}

// 与【上次】的展示共用截断规则。只比较标题，不包括相对时间和轮数。
export function visibleEpisodeTitle(text) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > 40 ? `${value.slice(0, 39)}…` : value
}

function fingerprint(text) {
  const key = String(text ?? '').normalize('NFKC').toLowerCase().trim()
    .replace(/\s+/gu, ' ').replace(/[。!?,]+$/u, '').replace(/(?<!\.)\.$/u, '')
  return createHash('sha256').update(key).digest('hex').slice(0, 24)
}

export function createRecallFilter(entry) {
  const history = new Set()
  const episodes = new Set()
  const counts = { crossTurn: 0, crossChannel: 0, episodeDuplicates: 0 }
  function repeated(key) {
    if (!entry.query.shown?.has(key)) return false
    counts.crossTurn++
    return true
  }
  return {
    counts,
    acceptHistory(excerpt) {
      const key = fingerprint(excerpt)
      if (repeated(key)) return false
      history.add(key)
      // 长片段也覆盖它的标题，但仅展示过标题不能挡住后半段有新信息的长片段。
      const title = visibleEpisodeTitle(excerpt)
      if (title !== excerpt) history.add(fingerprint(title))
      return true
    },
    acceptEpisode(episode) {
      const key = fingerprint(visibleEpisodeTitle(episode.title))
      if (repeated(key)) return false
      if (history.has(key)) { counts.crossChannel++; return false }
      if (episodes.has(key)) { counts.episodeDuplicates++; return false }
      episodes.add(key)
      return true
    },
    finish(historyVisible, episodesVisible) {
      entry.pendingShown = [...(historyVisible ? history : []), ...(episodesVisible ? episodes : [])]
    },
  }
}

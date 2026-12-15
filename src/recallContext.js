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
  context.readDebug = (caller, target = caller, previous = false) => {
    if (!caller || !target) return null
    const entry = entries.get(target)
    const snapshot = previous ? entry?.previousDebug : entry?.debug
    if (!snapshot || (target !== caller && (!snapshot.project || snapshot.project !== entries.get(caller)?.project))) return null
    return snapshot
  }
  return context
}

export function cueKind(text) {
  const key = String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s，,。.!！、]+/gu, '')
  if (!key || /^(?:好[的啊吧]?|可以|行|嗯+|收到|明白了?|谢谢|ok|okay)$/.test(key)) return 'ack'
  if (/^(?:好的?|可以|行|ok)?(?:请)?(?:继续(?:下一步|下去)?|下一步|接着来|goon|continue)(?:吧)?$/.test(key)) return 'continue'
  return 'topic'
}

export function beginQuery(entry, text, messageId, embedder, onError, project) {
  const kind = cueKind(text)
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
  const query = { text: String(text ?? '').slice(0, 400), messageId, vector: null, turn: entry.turn }
  entry.query = query
  entry.topic = query
  if (embedder && query.text) {
    embedder.embed([query.text]).then(([vec]) => { query.vector = vec ?? null }).catch(onError)
  }
  return query
}

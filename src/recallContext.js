// 不持有宿主 Session；限制长期运行时保留的临时查询数量。
export function createRecallContexts() {
  const entries = new Map()
  return (session) => {
    const key = session?.header?.id ?? session?.id ?? null
    const entry = entries.get(key) ?? {
      query: { text: '' }, pendingNudge: null, nudgedKeys: new Set(), lastNudgeAt: 0, nudgeCount: 0,
    }
    entries.delete(key)
    entries.set(key, entry)
    if (entries.size > 256) entries.delete(entries.keys().next().value)
    return entry
  }
}

export function beginQuery(entry, text, messageId, embedder, onError) {
  // 每次替换对象；即使连续两句相同，旧请求也只能写回自己的对象。
  const query = { text: String(text ?? '').slice(0, 400), messageId, vector: null }
  entry.query = query
  if (embedder && query.text) {
    embedder.embed([query.text]).then(([vec]) => { query.vector = vec ?? null }).catch(onError)
  }
  return query
}

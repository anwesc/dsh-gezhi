/**
 * 对话 → 心情：订阅 session/event，把老大的话记进索引、做证据缓冲、
 * 评估情绪（affect）、触发记忆提示；裂痕的缓和也走这里。
 *
 * 只认 source.kind === 'user'：skill 注入、goal 续跑、文件变更通知都不是"老大说话"。
 */
import { appraise } from '../appraisal.js'
import { detectMend } from '../bond.js'
import { SHIFT } from '../traits.js'

/**
 * 证据核验：突变/关系变化的 evidence 必须是用户最近真的说过的话。
 * 只认本进程见过的消息（最多 60 条）——重启后缓冲区是空的，那就诚实拒绝，
 * 而不是"看起来像就放行"。
 */
export function createEvidenceCheck() {
  const texts = []
  const norm = (value) => String(value ?? '').replace(/\s+/g, '').trim()
  return {
    remember(text) {
      const clean = String(text ?? '').trim()
      if (!clean) return
      texts.push(norm(clean.slice(0, 4000)))
      while (texts.length > SHIFT.evidenceWindow) texts.shift()
    },
    verify(quote) {
      const q = norm(quote)
      if (!q) return false
      return texts.some((text) => text.includes(q))
    },
    size() {
      return texts.length
    },
  }
}

/** content blocks → 纯文本 */
export function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/**
 * @param {{
 *   ctx: any,
 *   refresh: () => { state: any },
 *   record: (event: object) => any,
 *   recordMessage: (role: string, text: string, session: any) => any,
 *   recallContext: (session: any) => any,
 *   noteCue: (text: string, session: any, messageId?: string) => void,
 *   maybeNudge: (text: string, entry: any) => void,
 *   settleBond?: (at?: number) => object | null,
 *   log: any,
 * }} deps
 */
export function registerConversation({ ctx, refresh, record, recordMessage, recallContext, noteCue, maybeNudge, settleBond, cancelIdle, log }) {
  // 裂痕的缓和走对话本身：用户道歉/示好、或自己道歉，都会自动记一条 mend 事件，
  // 把热度一点点浇灭。不需要谁去点"修复"按钮，但也不会凭空自己好。
  function mendFrom(text, role) {
    const { state } = refresh()
    if (!state.bond?.rift) return
    const signal = detectMend(text, role)
    if (!signal) return
    record({ kind: 'bond', action: 'mend', delta: signal.delta, why: signal.why, role })
  }

  ctx.on('session/event', (session, event) => {
    try {
      if (event?.type === 'assistant/message') {
        const text = textOf(event.data?.message?.content)
        if (!text) return
        recordMessage('assistant', text, session)
        mendFrom(text, 'assistant')
        settleBond?.()
        return
      }
      if (event?.type !== 'user/message') return
      const data = event.data ?? {}
      if (data.source?.kind !== 'user') return
      cancelIdle?.()
      const text = textOf(data.content)
      if (!text) return
      // 先取上一轮时间，再记录消息：否则记录本身会刷新 lastEventAt，把"隔了多久"的信号抹掉
      const before = refresh().state
      const prevAt = before.stats?.lastEventAt ? Date.parse(before.stats.lastEventAt) : null
      const message = recordMessage('user', text, session)
      const entry = recallContext(session)
      const cwd = session?.header?.cwd
      if (!entry.evidence || entry.cwd !== cwd) {
        entry.cwd = cwd
        entry.evidence = createEvidenceCheck()
        entry.signalSeen = new Map()
        entry.loopSeen = new Set()
        entry.pendingNudge = null
        entry.nudgedKeys.clear()
        entry.lastNudgeAt = entry.nudgeCount = 0
      }
      entry.evidence.remember(text)
      mendFrom(text, 'user')

      const { state } = refresh()
      if (state.phase !== 'active') return

      const now = Date.now()
      const signal = appraise({ text, role: 'user', at: now, prevAt })
      record({
        kind: 'affect',
        when: new Date(now),
        signal: { v: signal.v, e: signal.e, t: signal.t },
        why: signal.why,
        role: 'user',
      })
      settleBond?.()
      noteCue(text, session, message?.id)
      maybeNudge(text, entry)
    } catch (error) {
      log.warn?.(`[personality] 处理对话事件失败：${error.message}`)
    }
  })
}

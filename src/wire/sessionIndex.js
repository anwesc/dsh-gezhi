/**
 * 对话索引：消息落 journal、情节归纳、工作记录收口、历史召回。
 * 只依赖注入进来的 record/refresh，不直接碰 journal 文件。
 */
import { hasSensitive } from '../remind.js'
import { createMessageIndex, recallLinesDetailed, scopeIndex } from '../indexer.js'
import { searchVectors } from '../vectors.js'
import { WORKLOG, buildWorklogSegment, mergeWorklog, worklogPath } from '../worklog.js'

/**
 * @param {{ cfg: object, record: (draft: object) => any, refresh: () => any, getCurrent: () => any,
 *   vectors: any, worklogBuffer: any, episodeBuffer: any, projectId: (cwd?: string) => string | undefined,
 *   sessionCwd: (agent: any) => string | undefined, log: any }} deps
 */
export function createSessionIndex({ cfg, record, refresh, getCurrent, vectors, worklogBuffer, episodeBuffer, projectId, sessionCwd, log }) {
  const messageIndexNow = createMessageIndex()

  function recallFor(session, entry, acceptHistory) {
    const { query, kind } = entry
    let skipped = ''
    if (!query.text) skipped = kind === 'ack' ? '确认语' : '无有效主题'
    else if (cfg.memory.recallEnabled === false) skipped = '历史召回已关闭'
    else if (Number(cfg.memory.recallMaxLines ?? 2) <= 0) skipped = '行数上限为零'
    if (skipped) return { text: '', skipped }
    const index = scopeIndex(messageIndexNow(getCurrent().scan.events), projectId(session?.header?.cwd),
      session?.header?.id ?? session?.id, query.messageId)
    const vectorHits = query.vector
      ? searchVectors(vectors.store(), query.vector, undefined, new Set(index.docs.map(doc => doc.id))) : []
    return recallLinesDetailed(index, query.text, cfg.memory, { vectorHits, acceptHistory, wantsSteps: entry.wantsSteps })
  }

  /**
   * 回合结束：把这一轮动过手的动作落成当天的工作记录。
   * 只记结构化事实（改了什么文件、跑了什么命令），不做语义推断。
   */
  function flushWorklog(agent) {
    if (!agent || cfg.worklog?.enabled === false) return
    const actions = worklogBuffer.take(agent.id)
    const min = Math.max(1, Number(cfg.worklog?.minActions ?? WORKLOG.minActions))
    if (actions.length < min) return
    const now = Date.now()
    const path = worklogPath(sessionCwd(agent), now)
    const prev = refresh().state.pages?.[path]
    if (prev?.forgottenAt) return // 记过又被删掉，就别再复活
    const segment = buildWorklogSegment(actions, now, cfg.worklog ?? WORKLOG)
    const content = mergeWorklog(prev?.content, segment, cfg.worklog ?? WORKLOG)
    const [, day = '', name = ''] = path.split('/')
    try {
      record({
        kind: 'page',
        path,
        title: `${day.slice(5)} · ${name}`,
        content,
        gist: `${actions.length} 步：${actions.slice(0, 2).join('；')}`,
        tags: ['工作记录'],
        salience: 3,
      })
    } catch (error) {
      log.warn?.(`[personality] 写工作记录失败：${error.message}`)
    }
  }

  function recordMessage(role, text, session) {
    if (cfg.journal?.recordMessages === false) return null
    const clean = String(text ?? '').trim().slice(0, 2000)
    if (!clean) return null
    const sessionId = session?.header?.id ?? session?.id ?? null
    const cwd = session?.header?.cwd
    const safe = hasSensitive(clean) ? '[已过滤：含密钥或隐私信息]' : clean
    const event = record({ kind: 'message', role, text: safe, session: sessionId, project: projectId(cwd) })
    vectors.schedule()
    noteEpisode(sessionId ?? 'default', role, safe, event)
    return event
  }

  /** 把一条消息喂给情节缓冲；攒够一段就落一条 episode 事件。 */
  function noteEpisode(sessionId, role, text, event) {
    if (cfg.episode?.enabled === false || !event) return
    try {
      const closed = episodeBuffer.record(
        sessionId,
        { id: event.id, role, text, project: event.project, atMs: Date.parse(event.at) || Date.now() },
        refresh().state.mood,
      )
      writeEpisode(closed)
    } catch (error) {
      log.warn?.(`[personality] 归纳情节失败：${error.message}`)
    }
  }

  function writeEpisode(episode) {
    if (!episode) return
    try {
      // episode.id 放进 episodeId：事件自己的 id 由 journal 分配，不能被覆盖
      const { id: episodeId, ...rest } = episode
      record({ kind: 'episode', episodeId, ...rest })
    } catch (error) {
      log.warn?.(`[personality] 写情节失败：${error.message}`)
    }
  }

  return { recallFor, flushWorklog, recordMessage, writeEpisode }
}

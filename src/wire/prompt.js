import { buildInjection, buildUserInjection } from '../prompt.js'
import { observationLines } from '../observations.js'
import { userCall } from '../call.js'
import { memoryIndex } from '../memory.js'
import { nudgeLine } from '../remind.js'
import { createRecallFilter } from '../recallContext.js'
import { episodeRecallLine, findEpisodes } from '../episode.js'

/**
 * 注册两块 system prompt：persona（人格 + 心情 + 说话方式 + 记忆/召回）
 * 和 about-user（关于用户的观察，单独预算，可整体关掉）。
 */
export function registerPromptContexts({ ctx, cfg, refresh, recallContext, recallFor, foldReminder, loopHint, projectId, log }) {
  ctx.systemPrompt.context({
    name: 'persona',
    order: cfg.prompt.order,
    interpolate: false,
    text: ({ session } = {}) => {
      try {
        const { state } = refresh()
        const now = Date.now()
        const entry = recallContext(session)
        const { text: lastCue } = entry.query
        const index = memoryIndex(state, now, lastCue, { ...cfg.memory, subject: 'self', cwd: session?.header?.cwd })
        const nudge = entry.pendingNudge ? nudgeLine(entry.pendingNudge) : ''
        entry.pendingNudge = null
        const reminder = foldReminder(state, now)
        const filter = createRecallFilter(entry)
        const { text: recall, ...counts } = recallFor(session, entry, filter.acceptHistory)
        const options = { reminder, nudge, mood: cfg.mood, userName: cfg.userName }
        // 这句话聊到过的旧情节：给一行「上次聊到」，比只给记忆目录更有上下文
        const scope = { project: projectId(session?.header?.cwd), session: session?.header?.id ?? session?.id }
        const episodeHits = lastCue ? findEpisodes(state, lastCue, { nowMs: now, limit: 2, minScore: 0.34, scope }) : []
        const selectedEpisodes = episodeHits.filter(filter.acceptEpisode)
        if (selectedEpisodes.length) {
          options.episode = `【上次】${selectedEpisodes.map((item) => episodeRecallLine(item, now)).join('；')}`
        }
        options.loop = loopHint(state, now, scope, entry)
        // 预算裁剪交给 buildInjection：按段落优先级丢，超了也是先丢提醒、再丢情节、最后才硬截
        const prompt = buildInjection(state, now, {
          ...options,
          memory: index.text,
          recall,
          maxChars: Number(cfg.prompt.maxChars) || 0,
        })
        // 两段均整块裁剪。只保存本插件最终返回的计数，不保存提示词或候选原文。
        if (entry.turn && state.phase === 'active') {
          const injected = recall && prompt.includes(recall) ? counts.finalHits : 0
          const episodeInjected = options.episode && prompt.includes(options.episode) ? selectedEpisodes.length : 0
          filter.finish(injected > 0, episodeInjected > 0)
          entry.debug = {
            ...counts, ...filter.counts, turn: entry.turn, kind: entry.kind, topicTurn: entry.query.turn,
            project: entry.project, at: new Date(now).toISOString(),
            injected, episodes: episodeHits.length, episodeSelected: selectedEpisodes.length, episodeInjected,
          }
        }
        return prompt
      } catch (error) {
        log.warn?.(`[personality] 生成注入块失败：${error.message}`)
        return ''
      }
    },
  })

  ctx.systemPrompt.context({
    name: 'about-user',
    order: Number(cfg.prompt.userOrder) || 131,
    interpolate: false,
    text: ({ session } = {}) => {
      try {
        const { state } = refresh()
        if (state.phase === 'seed') return ''
        const index = memoryIndex(state, Date.now(), recallContext(session).query.text, {
          ...cfg.memory,
          cwd: session?.header?.cwd,
          subject: 'user',
          header: `【关于${userCall(state, cfg.userName)}】你观察到的事（不是他自己说的）：`,
        })
        const text = buildUserInjection(state, {
          memory: [observationLines(state).join('\n'), index.text].filter(Boolean).join('\n'),
        })
        const cap = Number(cfg.prompt.userMaxChars) || 0
        return cap > 0 && text.length > cap ? `${text.slice(0, Math.max(1, cap - 1))}…` : text
      } catch (error) {
        log.warn?.(`[personality] 生成用户模型块失败：${error.message}`)
        return ''
      }
    },
  })
}

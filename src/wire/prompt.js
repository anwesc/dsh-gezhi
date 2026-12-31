import { USER_INJECTION_NOTE, buildInjection, buildInjectionWithBudget, buildUserInjection } from '../prompt.js'
import { observationLines } from '../observations.js'
import { userCall } from '../call.js'
import { memoryIndex } from '../memory.js'
import { nudgeLine } from '../remind.js'
import { createRecallFilter } from '../recallContext.js'
import { episodeRecallLine, findEpisodes } from '../episode.js'
import { legacyProjectId } from './host.js'

const aboutUserHeader = (call) => `【关于${call}】你观察到的事（不是他自己说的）：`

const aboutUserEmptyHint = (call) => `【关于${call}】还没有形成关于${call}的稳定观察。聊天中如果${call}明确说出长期成立的偏好、习惯、沟通方式或边界，并且有可引用的原话，就调用 persona_observe 记一条（evidence 填原话，至少 4 个字）；一次性的事、猜测和敏感信息不要记。`

/** 关于用户的块：实时注入和设置页预览共用同一套拼装/截断逻辑。 */
function aboutUserBudget({ state, cfg, now, cue = '', cwd, workspace, scope }) {
  if (!state || state.phase === 'seed') return { text: '', maxChars: 0, used: 0, originalChars: 0, truncated: false }
  const cap = Number(cfg.prompt.userMaxChars) || 0
  // 设置页和 README 都说 0 表示关掉；之前这里只判断 cap > 0 再截，0 反而变成不限制。
  if (!(cap > 0)) return { text: '', maxChars: 0, used: 0, originalChars: 0, truncated: false, off: true }
  const call = userCall(state, cfg.userName)
  const header = aboutUserHeader(call)
  const lines = observationLines(state)
  const index = memoryIndex(state, now, cue, {
    ...cfg.memory,
    cwd,
    workspace,
    ...(scope ? { scope } : {}),
    subject: 'user',
    // 观察单独成段时自己带标题；没有观察才让索引带标题，避免同一块里重复出现两次
    header: lines.length ? '' : header,
  })
  const pageText = String(index.text ?? '').replace(/^\n+/, '').trimEnd()
  const parts = []
  if (lines.length) parts.push(`${header}\n${lines.join('\n')}`)
  if (pageText) parts.push(pageText)
  let memory = parts.join('\n').trim()
  const emptyHint = aboutUserEmptyHint(call)
  const fullText = buildUserInjection(state, { memory, emptyHint })
  let text = fullText
  let memoryCut = false
  if (memory) {
    // 用途说明永远保留：先把观察与记忆压到剩余预算内，说明本身不被上限切掉；
    // 上限小到连说明都放不下时才退回普通硬截。
    const room = cap - USER_INJECTION_NOTE.length - 1
    if (room >= 2 && memory.length > room) {
      memory = `${memory.slice(0, room - 1).trimEnd()}…`
      memoryCut = true
      text = buildUserInjection(state, { memory, emptyHint })
    }
  }
  if (text.length > cap) text = `${text.slice(0, Math.max(1, cap - 1))}…`
  const truncated = memoryCut || text !== fullText
  return {
    text,
    maxChars: cap,
    used: text.length,
    originalChars: fullText.length,
    truncated,
  }
}

function aboutUserText(args) {
  return aboutUserBudget(args).text
}

/**
 * 设置页的「当前提示词预览」：用默认的、不随会话变化的上下文渲染同样的人格块与
 * 用户模型块；不含按会话动态召回的旧对话、情节与提醒。
 */
export function buildPromptPreview({ cfg, state, now = Date.now() } = {}) {
  const generatedAt = new Date(now).toISOString()
  if (!state) return { persona: '', user: '', generatedAt }
  const detailed = buildInjectionWithBudget(state, now, {
    mood: cfg.mood,
    name: cfg.name,
    userName: cfg.userName,
    maxChars: Number(cfg.prompt.maxChars) || 0,
    custom: cfg.prompt.custom,
    memory:
      state.phase === 'seed'
        ? ''
        : memoryIndex(state, now, '', { ...cfg.memory, subject: 'self', scope: 'all' }).text,
  })
  const user = aboutUserBudget({ state, cfg, now, scope: 'all' })
  return {
    persona: detailed.text ?? '',
    user: user.text,
    generatedAt,
    budget: detailed.budget
      ? {
          persona: detailed.budget,
          user: { maxChars: user.maxChars, used: user.used, originalChars: user.originalChars, truncated: user.truncated },
        }
      : null,
  }
}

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
        const cwd = session?.header?.cwd
        const workspace = projectId?.(cwd)
        const index = memoryIndex(state, now, lastCue, { ...cfg.memory, subject: 'self', cwd, workspace })
        const nudge = entry.pendingNudge ? nudgeLine(entry.pendingNudge) : ''
        entry.pendingNudge = null
        const reminder = foldReminder(state, now, { cwd, workspace })
        const filter = createRecallFilter(entry)
        const { text: recall, ...counts } = recallFor(session, entry, filter.acceptHistory)
        const options = { reminder, nudge, mood: cfg.mood, name: cfg.name, userName: cfg.userName }
        // 这句话聊到过的旧情节：给一行「上次聊到」，比只给记忆目录更有上下文
        const project = projectId?.(cwd)
        const scope = {
          project: project ? [project, legacyProjectId(cwd)].filter(Boolean) : undefined,
          session: session?.header?.id ?? session?.id,
        }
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
          custom: cfg.prompt.custom,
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
        const cwd = session?.header?.cwd
        return aboutUserText({
          state,
          cfg,
          now: Date.now(),
          cue: recallContext(session).query.text,
          cwd,
          workspace: projectId?.(cwd),
        })
      } catch (error) {
        log.warn?.(`[personality] 生成用户模型块失败：${error.message}`)
        return ''
      }
    },
  })
}

/**
 * 注入块：把「我是谁 / 什么脾气 / 此刻什么心情 / 该怎么说话」压成一段短文本，
 * 挂到 system prompt 上（order 130，在记忆之后、工具说明之前）。
 *
 * 三条硬规矩写在这里，也写进注释，防止以后自己手滑：
 *   1. 只描述行为，不描述情绪——不让模型说"我很开心"，让它说得短一点。
 *   2. 数值是给模型校准的，不是给用户看的——明确要求不复述数字。
 *   3. 语气不影响事实：不确定就说不确定，这条优先级高于一切心情。
 */
import { AXES, AXIS_LABELS } from './traits.js'
import { BAND_INSTRUCTIONS, band, baseline, decay } from './mood.js'
import { bondLabel, riftLevelLabel } from './bond.js'
import { personaName, userCall } from './call.js'
import { gateGuide } from './gate.js'

const ORDER = 130
/** 用户补充块的字数上限：这块单独记预算，不占 prompt.maxChars */
export const CUSTOM_MAX_CHARS = 500

/**
 * 用户补充块：接在格·记忆块最后，按自己的上限裁剪，不参与 fitBlocks 的优先级淘汰。
 * 这样把 maxChars 调小也不会把用户亲手写的补充先丢掉。
 */
function customBody(custom) {
  const raw = typeof custom === 'string' ? custom.trim() : ''
  if (!raw) return ''
  return raw.length > CUSTOM_MAX_CHARS
    ? `${raw.slice(0, CUSTOM_MAX_CHARS - 1).trimEnd()}…`
    : raw
}

function appendCustom(text, custom) {
  const body = customBody(custom)
  if (!body) return text
  return text ? `${text}\n【用户补充】\n${body}` : `【用户补充】\n${body}`
}

function level(value) {
  if (value <= 0.35) return '低'
  if (value < 0.45) return '偏低'
  if (value <= 0.55) return '中'
  if (value < 0.65) return '偏高'
  return '高'
}

export function describeTraits(traits) {
  return AXES.map((axis) => `${AXIS_LABELS[axis]}${level(traits?.[axis]?.v ?? 0.5)}`).join(' ')
}

export function seedInjection(options = {}) {
  return [
    '【格·记忆】你还没有名字。',
    `这是第一次和${userCall(null, options.userName)}相处：自然一点，别搞仪式感，也别自称"AI 助手格·记忆模块"。`,
    '找机会问一句：希望怎么称呼你、你该怎么称呼他。拿到回答后调用 persona_seed 落地（name 必填，gender 和 user_call 可空），之后就不用再问了。',
    '在那之前，用"我"说话即可，不要给自己编名字。',
  ].join('\n')
}

/**
 * @param {object} state replay 出来的状态
 * @param {number} nowMs
 * @param {{memory?:string, reminder?:string, custom?:string, mood?:{halfLifeHours?:number}}} [options] memory 由 memory.js 生成，reminder 是折叠建议，custom 是用户补充块（独立预算），mood 让半衰期跟配置走
 * @returns {string|null} 需要注入的文本；null 表示这次不注入
 */
/** 注入块的段落优先级：数字越小越保。0 是底线，5 是可以最先丢的提醒。 */
const PRIORITY = { floor: 0, core: 1, style: 2, memory: 3, context: 4, hint: 5 }

/** 给设置页的预算明细用的段名。 */
export const INJECTION_PART_LABELS = {
  core: '底线与格',
  style: '说话方式',
  memory: '记忆索引',
  recall: '历史召回',
  guide: '写记忆准则',
  episode: '旧情节',
  nudge: '写记忆提醒',
  loop: '续聊提醒',
  reminder: '整理提醒',
}

/**
 * 按预算裁剪：先丢提醒，再丢情节，再丢记忆与召回，再一条条丢说话方式，最后才硬截。
 * 硬截只发生在「底线 + 格」都塞不下的时候，正常配置到不了这里。
 */
function packBlocks(blocks, cap) {
  const join = (list) => list.map((block) => block.text).join('\n')
  if (!(cap > 0) || join(blocks).length <= cap) return { text: join(blocks), dropped: [], hardTruncated: false }
  let list = blocks.slice()
  const dropped = []
  for (const threshold of [5, 4, 3, 2]) {
    if (join(list).length <= cap) break
    dropped.push(...list.filter((block) => block.priority >= threshold))
    list = list.filter((block) => block.priority < threshold)
  }
  if (join(list).length <= cap) return { text: join(list), dropped, hardTruncated: false }
  const floor = list.filter((block) => block.priority <= PRIORITY.core)
  dropped.push(...list.filter((block) => block.priority > PRIORITY.core))
  return { text: `${join(floor).slice(0, Math.max(1, cap - 1))}…`, dropped, hardTruncated: true }
}

/**
 * @param {object} state replay 出来的状态
 * @param {number} nowMs
 * @param {{memory?:string, recall?:string, episode?:string, nudge?:string, loop?:string, reminder?:string, custom?:string, maxChars?:number, mood?:{halfLifeHours?:number}, userName?:string}} [options]
 * @returns {string|null} 需要注入的文本；null 表示这次不注入
 */
export function buildInjectionWithBudget(state, nowMs = Date.now(), options = {}) {
  if (!state || state.phase === 'seed') {
    return {
      text: appendCustom(seedInjection({ userName: options.userName }), options.custom),
      budget: null,
    }
  }

  const mood = decay(state.mood, baseline(state.traits), nowMs, options.mood?.halfLifeHours)
  const b = band(mood)
  const name = personaName(state, options.name) || '我'
  const call = options.userName || state.profile?.userCall ? `你称呼对方为「${userCall(state, options.userName)}」。` : ''
  const blocks = []
  const push = (text, priority, key) => blocks.push({ text, priority, key })

  push(`【格·记忆】你叫${name}。${call}`, PRIORITY.core, 'core')
  push(`性格：${describeTraits(state.traits)}（亲密度 ${state.intimacy.toFixed(2)}，已聊 ${state.stats?.userTurns ?? 0} 轮）。`, PRIORITY.core, 'core')
  const bond = state.bond ?? { level: 0, rift: null }
  const riftLevel = bond.rift ? riftLevelLabel(bond.rift.heat) : null
  push(`关系：${bondLabel(bond.level)}${bond.rift ? `，之间有疙瘩（${riftLevel}）` : ''}。`, PRIORITY.core, 'core')
  push(`此刻心情：${b.label}（愉悦 ${mood.v.toFixed(2)} / 精力 ${mood.e.toFixed(2)} / 紧绷 ${mood.t.toFixed(2)}）。`, PRIORITY.core, 'core')
  push('这一档的说话方式：', PRIORITY.style, 'style')
  for (const rule of BAND_INSTRUCTIONS[b.id] ?? []) push(`- ${rule}`, PRIORITY.style, 'style')
  if (bond.rift) push(`- 之间有没解开的疙瘩（${riftLevel}）：别装没事，也别硬道歉；对方递台阶就接住，一句就够。`, PRIORITY.style, 'style')
  push('注意：数值只给你自己校准用，不要复述、不要解释、不要说"我现在心情如何"。', PRIORITY.floor, 'core')
  push('注意：语气只影响怎么说，不影响怎么说实话——不确定就说不确定，这条永远优先。', PRIORITY.floor, 'core')
  if (options.memory) push(options.memory, PRIORITY.memory, 'memory')
  if (options.recall) push(options.recall, PRIORITY.memory, 'recall')
  if (options.episode) push(options.episode, PRIORITY.context, 'episode')
  // 常驻准则：这个插件不会自己写记忆，靠模型在对话里落事件。
  // 写成常驻的一行、而不是临时提醒，用户看不到；成本是每轮多几十个字。
  if (options.rememberRule !== false) {
    push(gateGuide('self'), PRIORITY.memory, 'guide')
  }
  if (options.nudge) push(options.nudge, PRIORITY.hint, 'nudge')
  if (options.loop) push(options.loop, PRIORITY.hint, 'loop')
  if (options.reminder) push(options.reminder, PRIORITY.hint, 'reminder')

  const cap = Number(options.maxChars) || 0
  const full = blocks.map((block) => block.text).join('\n')
  const packed = packBlocks(blocks, cap)
  const parts = []
  const byKey = new Map()
  for (const block of blocks) {
    let part = byKey.get(block.key)
    if (!part) {
      part = { key: block.key, label: INJECTION_PART_LABELS[block.key] ?? block.key, chars: 0, kept: false }
      byKey.set(block.key, part)
      parts.push(part)
    }
    part.chars += block.text.length
    if (!packed.dropped.includes(block)) part.kept = true
  }
  // 设置页按块展示预览时需要每块自己的文本与裁剪结果。
  // text 是这一块的原文；keptText 是这一轮真正会注入的部分（被裁为空，硬截时为截后的前缀）。
  for (const part of parts) {
    const own = blocks.filter((block) => block.key === part.key)
    part.text = own.map((block) => block.text).join('\n')
    part.keptText = packed.hardTruncated
      ? (part.kept && part.key === 'core' ? packed.text : '')
      : (part.kept ? part.text : '')
    part.keptChars = part.keptText.replace(/\n/g, '').length
  }
  const rawCustom = typeof options.custom === 'string' ? options.custom.trim() : ''
  const custom = customBody(options.custom)
  return {
    text: appendCustom(packed.text, options.custom),
    budget: {
      maxChars: cap,
      used: packed.text.length,
      originalChars: full.length,
      hardTruncated: packed.hardTruncated,
      parts,
      custom: {
        maxChars: CUSTOM_MAX_CHARS,
        used: Math.min(rawCustom.length, CUSTOM_MAX_CHARS),
        originalChars: rawCustom.length,
        truncated: rawCustom.length > CUSTOM_MAX_CHARS,
        text: custom,
      },
    },
  }
}

export function buildInjection(state, nowMs = Date.now(), options = {}) {
  return buildInjectionWithBudget(state, nowMs, options).text
}

/**
 * 用户模型块：关于老大的观察，单独一段、单独预算。
 * 只喂「通常怎样」，不进格的叙事；并要求模型别拿它编共鸣。
 */
export const USER_INJECTION_NOTE = '注意：这是你长期观察到的事（不是他自己贴的标签），用来调整你的做法：他偏好先看方案就先给方案、偏好点选步骤就写点选步骤，以此类推。别逐条复述，也别说"我懂你"；和当前明确要求冲突时以当前要求为准，拿不准就别硬套。'

export function buildUserInjection(state, options = {}) {
  if (!state || state.phase === 'seed') return ''
  const memory = String(options.memory ?? '').trim()
  // 空态：还没有任何观察/记忆页时，给一句可执行的提醒，鼓励模型在遇到稳定偏好时调用 persona_observe
  if (!memory) return String(options.emptyHint ?? '').trim()
  return `${memory}\n${USER_INJECTION_NOTE}`
}

export function injectionMeta(state, nowMs = Date.now(), options = {}) {
  const mood = decay(state.mood, baseline(state.traits), nowMs)
  return {
    order: ORDER,
    phase: state.phase,
    band: band(mood).id,
    bandLabel: band(mood).label,
    mood: { v: mood.v, e: mood.e, t: mood.t },
    name: personaName(state, options.name) || null,
  }
}

export { ORDER as INJECTION_ORDER }

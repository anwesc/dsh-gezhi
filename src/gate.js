/**
 * 写入门控：决定「该不该记」，而不是「怎么提醒记」。
 *
 * remind.js 管的是「你该记了」的提醒；这里管的是反过来的事——
 * 有些话看着像记忆，其实不该进长期记忆：
 *   一次性的事（今天/这次/临时）→ 放进去只会迅速过时；
 *   猜的、模糊评价（看起来/似乎）→ 没有原话支撑，等于编；
 *   太短 → 一句话里没有可复用的信息。
 *
 * 规则是硬过滤（返回 ok:false 让工具拒绝写入），但留了 force 逃生口：
 * 用户明确说「记住这个」时，模型可以强行写。
 */

export const GATE = {
  enabled: true,
  /** 太短就不像一条记忆（观察可以更短） */
  minContentChars: 3,
  /** 观察类：低于这个置信度且没有原话证据，不写 */
  minConfidence: 0.7,
}

/** 一次性：只在当下成立的描述 */
const ONCE = /今天|今晚|刚才|刚刚|这次|本次|临时|先这样|这会儿|这一回|眼下|待会儿/
/** 长期：出现这些词说明讲的是规矩而不是某一天 */
const LASTING = /总是|永远|以后|每次|约定|偏好|习惯|规则|不许|不要|必须|都得|一律|长期|都这样|别再/

/** 猜的和模糊评价 */
const VAGUE = /^(感觉|似乎|好像|大概|也许|可能|或许|估计)|看起来|显得|有点像是|应该是/

function chars(text) {
  return String(text ?? '').replace(/\s+/g, '').length
}

/**
 * 判断一条待写记忆是否放行。
 * @returns {{ok: true} | {ok: false, code: string, reason: string, hint: string}}
 */
export function checkWrite({ subject = 'self', title = '', content = '', evidence = '', confidence, force = false, minChars, config = {} } = {}) {
  const limits = { ...GATE, ...(config ?? {}) }
  const minContentChars = Number.isFinite(Number(minChars)) ? Number(minChars) : limits.minContentChars
  if (force || limits.enabled === false) return { ok: true }

  const text = `${title} ${content}`.trim()
  if (chars(text) < minContentChars) {
    return {
      ok: false,
      code: 'short',
      reason: '内容太短，看不出记的是什么',
      hint: '写成一句能独立看懂的话，以后翻到不用再猜。',
    }
  }

  const hasEvidence = chars(evidence) >= 4
  const vague = [title, content].some((field) => VAGUE.test(String(field ?? '').trim()))
  if (!hasEvidence && vague) {
    return {
      ok: false,
      code: 'vague',
      reason: '这是猜的、不是他说的',
      hint: '要么抄一句原话填 evidence，要么这次不记。',
    }
  }

  if (!LASTING.test(text) && ONCE.test(text)) {
    return {
      ok: false,
      code: 'one-off',
      reason: '这是一次性的事，长期记忆里会迅速过时',
      hint: '如果要记，写成长期成立的规矩（「以后…」「每次…」）；确实是临时事就别记。',
    }
  }

  if (subject === 'user' && !hasEvidence) {
    const level = Number(confidence)
    if (Number.isFinite(level) && level < limits.minConfidence) {
      return {
        ok: false,
        code: 'low-confidence',
        reason: `置信度 ${level} 太低，又没抄原话`,
        hint: '只见过一次别当规律：补一句原话，或者等它再出现一次。',
      }
    }
  }

  return { ok: true }
}

/** 从插件配置里取出本模块的开关（配置是扁平键，放在 memory 段）。 */
export function gateConfig(cfg) {
  const m = cfg?.memory ?? {}
  const level = Number(m.gateMinConfidence)
  return {
    enabled: m.gateEnabled !== false,
    minConfidence: Number.isFinite(level) ? level : GATE.minConfidence,
    minContentChars: GATE.minContentChars,
  }
}

/** 注入用的常驻准则：self（格·记忆）与 user（用户模型）各一套。 */
export function gateGuide(subject = 'self') {
  if (subject === 'user') {
    return '怎么观察：证据是原话，不是印象——抄不出来就不记；只见过一次别当规律。'
  }
  return '怎么记：只记长期成立的事（约定/偏好/边界/判断）——长期的用 persona_remember，对方的习惯用 persona_observe（带原话），用户明确评价你的说话方式/性格时用 persona_grow 记一步（带原话）；一次性的事、猜的、模糊评价都不记。别向对方宣布你在记。'
}

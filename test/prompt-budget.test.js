import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_CONFIG } from '../src/config.js'
import { makeEvent } from '../src/journal.js'
import { emptyState, fold } from '../src/replay.js'
import {
  USER_INJECTION_NOTE,
  buildInjection,
  buildInjectionWithBudget,
  CUSTOM_MAX_CHARS,
  INJECTION_PART_LABELS,
} from '../src/prompt.js'
import { buildPromptPreview } from '../src/wire/prompt.js'

const T0 = new Date('2026-11-01T10:00:00+08:00')

function activeState() {
  return fold([
    makeEvent('seed', 'dev-a', { name: '阿鱼', userCall: '老大' }, T0),
    makeEvent('observation', 'dev-a', {
      key: '沟通', value: '喜欢先听结论', evidence: '你先说结论', confidence: 0.7,
    }, new Date(T0.getTime() + 1000)),
  ]).state
}

function config(patch = {}) {
  const next = structuredClone(DEFAULT_CONFIG)
  Object.assign(next.prompt, patch)
  return next
}

const options = {
  memory: '- [a/b] 一条记忆',
  recall: '你以前说过：测试要跑完',
  episode: '【上次】「情节层怎么切段」（2 天前）',
  nudge: '要不要记一条？',
  loop: '上次有件事没接上：「xxx」',
  reminder: '记忆整理：标签「a」有 3 条旧记忆',
  rememberRule: false,
}

test('注入预算：明细与文本一致，预算只算人格块，用户补充另算', () => {
  const state = activeState()
  const custom = '回答先给结论。'
  const detailed = buildInjectionWithBudget(state, T0.getTime(), { ...options, custom, maxChars: 320 })
  assert.equal(detailed.text, buildInjection(state, T0.getTime(), { ...options, custom, maxChars: 320 }))
  assert.equal(detailed.budget.maxChars, 320)
  assert.equal(detailed.budget.hardTruncated, false)
  const suffix = `\n【用户补充】\n${custom}`
  assert.ok(detailed.text.endsWith(suffix))
  assert.equal(detailed.budget.used, detailed.text.length - suffix.length)
  assert.equal(detailed.budget.custom.originalChars, custom.length)
  assert.equal(detailed.budget.custom.used, custom.length)
  assert.equal(detailed.budget.custom.truncated, false)
  assert.equal(detailed.budget.custom.maxChars, CUSTOM_MAX_CHARS)

  const parts = detailed.budget.parts
  assert.equal(parts.find((part) => part.key === 'memory').kept, true)
  assert.equal(parts.find((part) => part.key === 'memory').label, INJECTION_PART_LABELS.memory)
  assert.equal(parts.find((part) => part.key === 'memory').chars, options.memory.length)
  assert.equal(parts.find((part) => part.key === 'memory').text, options.memory)
  assert.equal(parts.find((part) => part.key === 'memory').keptText, options.memory)
  assert.equal(parts.find((part) => part.key === 'memory').keptChars, options.memory.length)
  assert.equal(parts.find((part) => part.key === 'core').label, '底线与格')
  assert.ok(parts.find((part) => part.key === 'core').text.includes('不确定就说不确定'))
  assert.ok(parts.find((part) => part.key === 'core').keptText.includes('不确定就说不确定'))
  assert.equal(parts.find((part) => part.key === 'episode').kept, true)
  assert.equal(detailed.budget.custom.text, custom)
})

test('注入预算：超限先整块丢提醒和情节，被丢的块在明细里标 kept=false', () => {
  const state = activeState()
  const roomy = buildInjectionWithBudget(state, T0.getTime(), { ...options, maxChars: 330 })
  assert.equal(roomy.budget.hardTruncated, false)
  assert.ok(roomy.text.length <= 330)
  assert.equal(roomy.budget.used, roomy.text.length)
  const kept = (result) => Object.fromEntries(result.budget.parts.map((part) => [part.key, part.kept]))
  assert.equal(kept(roomy).episode, true)
  assert.equal(kept(roomy).nudge, false)
  assert.equal(kept(roomy).loop, false)
  assert.equal(kept(roomy).reminder, false)
  assert.ok(roomy.text.includes('【上次】'))
  assert.ok(!roomy.text.includes('记忆整理'))
  const roomyEpisode = roomy.budget.parts.find((part) => part.key === 'episode')
  assert.equal(roomyEpisode.keptText, options.episode)
  assert.equal(roomyEpisode.keptChars, options.episode.length)
  assert.equal(roomyEpisode.text, options.episode)
  const roomyNudge = roomy.budget.parts.find((part) => part.key === 'nudge')
  assert.equal(roomyNudge.keptText, '')
  assert.equal(roomyNudge.text, options.nudge)

  const tight = buildInjectionWithBudget(state, T0.getTime(), { ...options, maxChars: 200 })
  assert.equal(tight.budget.hardTruncated, false)
  assert.ok(tight.text.length <= 200)
  assert.equal(kept(tight).core, true)
  assert.equal(kept(tight).style, false)
  assert.equal(kept(tight).memory, false)
  assert.equal(kept(tight).episode, false)
  assert.ok(tight.text.includes('不确定就说不确定'))
  assert.ok(!tight.text.includes('【上次】'))
  assert.equal(tight.budget.parts.find((part) => part.key === 'memory').keptText, '')
})

test('注入预算：底线与人格都塞不下时硬截到上限以内并标记 hardTruncated', () => {
  const state = activeState()
  const squeezed = buildInjectionWithBudget(state, T0.getTime(), { ...options, maxChars: 120 })
  assert.equal(squeezed.budget.hardTruncated, true)
  assert.ok(squeezed.text.length <= 120)
  assert.equal(squeezed.budget.used, squeezed.text.length)
  assert.ok(squeezed.text.endsWith('…'))
  const kept = squeezed.budget.parts.filter((part) => part.kept).map((part) => part.key)
  assert.deepEqual(kept, ['core'])
  const squeezedCore = squeezed.budget.parts.find((part) => part.key === 'core')
  assert.equal(squeezedCore.keptText, squeezed.text)
  assert.ok(squeezedCore.keptText.endsWith('…'))
  assert.ok(squeezedCore.keptText.length < squeezedCore.text.length)
  assert.ok(squeezedCore.keptChars < squeezedCore.chars)
  assert.equal(squeezed.budget.parts.find((part) => part.key === 'style').keptText, '')
})

test('注入预算：用户补充超 500 字只截补充本身，明细标记 truncated', () => {
  const state = activeState()
  const custom = '长'.repeat(CUSTOM_MAX_CHARS + 80)
  const detailed = buildInjectionWithBudget(state, T0.getTime(), { ...options, custom })
  assert.equal(detailed.budget.custom.originalChars, custom.length)
  assert.equal(detailed.budget.custom.used, CUSTOM_MAX_CHARS)
  assert.equal(detailed.budget.custom.truncated, true)
  const body = detailed.text.slice(detailed.text.indexOf('【用户补充】\n') + '【用户补充】\n'.length)
  assert.equal(body.length, CUSTOM_MAX_CHARS)
  assert.ok(body.endsWith('…'))
  assert.equal(detailed.budget.custom.text, body)
})

test('注入预算：seed 阶段没有裁剪明细，也不影响首次引导文本', () => {
  const state = emptyState()
  const detailed = buildInjectionWithBudget(state, T0.getTime(), { custom: '先问清楚再动手。', maxChars: 20 })
  assert.equal(detailed.budget, null)
  assert.equal(detailed.text, buildInjection(state, T0.getTime(), { custom: '先问清楚再动手。', maxChars: 20 }))
  assert.match(detailed.text, /【用户补充】\n先问清楚再动手。$/)
})

test('prompt 预览：带人格块/用户模型块预算与裁剪明细', () => {
  const state = activeState()
  const preview = buildPromptPreview({ cfg: config({ custom: '回答先给结论。' }), state, now: T0.getTime() })
  assert.ok(preview.budget?.persona)
  assert.ok(preview.budget?.user)
  assert.equal(preview.budget.persona.maxChars, DEFAULT_CONFIG.prompt.maxChars)
  assert.equal(preview.budget.persona.used, preview.persona.length - '\n【用户补充】\n回答先给结论。'.length)
  assert.equal(preview.budget.persona.hardTruncated, false)
  assert.ok(preview.budget.persona.parts.some((part) => part.key === 'core' && part.kept))
  assert.equal(preview.budget.persona.custom.used, '回答先给结论。'.length)
  assert.equal(preview.budget.persona.custom.text, '回答先给结论。')
  for (const part of preview.budget.persona.parts) {
    assert.equal(typeof part.text, 'string')
    assert.equal(typeof part.keptText, 'string')
    assert.equal(part.kept, part.keptText.length > 0)
    assert.ok(preview.budget.persona.parts.some((item) => item.keptText === part.keptText))
  }
  assert.deepEqual(preview.budget.user, {
    maxChars: DEFAULT_CONFIG.prompt.userMaxChars,
    used: preview.user.length,
    originalChars: preview.user.length,
    truncated: false,
  })
  assert.equal(preview.persona.length, preview.budget.persona.used + '\n【用户补充】\n回答先给结论。'.length)

  const seed = buildPromptPreview({ cfg: config(), state: emptyState(), now: T0.getTime() })
  assert.equal(seed.budget, null)
})

test('prompt 预览：用户模型上限 0 表示关掉，超限会在末尾加省略号', () => {
  const state = activeState()
  const off = buildPromptPreview({ cfg: config({ userMaxChars: 0 }), state, now: T0.getTime() })
  assert.equal(off.user, '')
  assert.equal(off.budget.user.maxChars, 0)
  assert.equal(off.budget.user.used, 0)
  assert.equal(off.budget.user.truncated, false)

  const tight = buildPromptPreview({ cfg: config({ userMaxChars: 24 }), state, now: T0.getTime() })
  assert.ok(tight.user.length <= 24)
  assert.equal(tight.user.length, 24)
  assert.ok(tight.user.endsWith('…'))
  assert.equal(tight.budget.user.maxChars, 24)
  assert.equal(tight.budget.user.used, 24)
  assert.ok(tight.budget.user.originalChars > 24)
  assert.equal(tight.budget.user.truncated, true)
})

test('prompt 预览：用户模型上限紧时先压观察，保留可执行的用途说明', () => {
  const state = activeState()
  const tight = buildPromptPreview({ cfg: config({ userMaxChars: 130 }), state, now: T0.getTime() })
  assert.ok(tight.user.length <= 130)
  assert.ok(tight.user.includes(USER_INJECTION_NOTE), '用途说明不能被上限裁掉')
  assert.match(tight.user, /^【关于老大】你观察到的事（不是他自己说的）：/)
  assert.match(tight.user, /…/, '观察放不下时截断并标省略号')
  assert.equal(tight.budget.user.truncated, true)
  assert.ok(tight.budget.user.originalChars > tight.budget.user.used)

  // 上限小到连说明都放不下时才整体硬截
  const tiny = buildPromptPreview({ cfg: config({ userMaxChars: 24 }), state, now: T0.getTime() })
  assert.equal(tiny.user.length, 24)
  assert.ok(tiny.user.endsWith('…'))
})

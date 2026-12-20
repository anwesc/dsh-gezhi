import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_CONFIG } from '../src/config.js'
import { makeEvent } from '../src/journal.js'
import { emptyState, fold } from '../src/replay.js'
import { buildInjection, CUSTOM_MAX_CHARS } from '../src/prompt.js'
import { buildPromptPreview } from '../src/wire/prompt.js'
import { EDITABLE, sanitizePatch } from '../src/settings.js'

const T0 = new Date('2026-11-01T10:00:00+08:00')

function activeState() {
  return fold([
    makeEvent('seed', 'dev-a', { name: '阿鱼', userCall: '老大' }, T0),
    makeEvent('observation', 'dev-a', {
      key: '沟通', value: '喜欢先听结论', evidence: '你先说结论', confidence: 0.7,
    }, new Date(T0.getTime() + 1000)),
  ]).state
}

const cfg = (custom) => {
  const next = structuredClone(DEFAULT_CONFIG)
  next.prompt.custom = custom
  return next
}

test('prompt.custom: 接在人格块最后，原有人格内容不变', () => {
  const state = activeState()
  const base = buildInjection(state, T0.getTime())
  const custom = '回答先给结论。\n不要用敬语。'
  const out = buildInjection(state, T0.getTime(), { custom })
  assert.equal(out, `${base}\n【用户补充】\n${custom}`)
})

test('prompt.custom: 独立预算，调小 maxChars 不会丢掉用户补充', () => {
  const state = activeState()
  const custom = '每次回答控制在三句以内。'
  const base = buildInjection(state, T0.getTime(), { maxChars: 200 })
  const out = buildInjection(state, T0.getTime(), { maxChars: 200, custom })
  assert.ok(base.length <= 200)
  assert.equal(out, `${base}\n【用户补充】\n${custom}`)
})

test('prompt.custom: 空值/非字符串忽略，超长只截补充本身', () => {
  const state = activeState()
  const plain = buildInjection(state, T0.getTime())
  for (const value of ['', '   ', '\n\t', null, undefined, 12, {}]) {
    assert.equal(buildInjection(state, T0.getTime(), { custom: value }), plain)
  }
  const long = '长'.repeat(CUSTOM_MAX_CHARS + 50)
  const out = buildInjection(state, T0.getTime(), { custom: long })
  const body = out.slice(out.indexOf('【用户补充】\n') + '【用户补充】\n'.length)
  assert.equal(body.length, CUSTOM_MAX_CHARS)
  assert.ok(body.endsWith('…'))
})

test('prompt.custom: 首次引导（seed）也会附上用户补充', () => {
  const state = emptyState()
  const out = buildInjection(state, T0.getTime(), { custom: '先问清楚再动手。' })
  assert.match(out, /【用户补充】\n先问清楚再动手。$/)
})

test('prompt.custom: 默认值是空串，设置白名单接受并裁剪 500 字以内文本', () => {
  assert.equal(DEFAULT_CONFIG.prompt.custom, '')
  assert.deepEqual(EDITABLE['prompt.custom'], { type: 'string', maxLength: 500 })
  const ok = sanitizePatch({ prompt: { custom: '  先给结论  ' } })
  assert.equal(ok.ok, true)
  assert.equal(ok.patch.prompt.custom, '先给结论')
  assert.equal(sanitizePatch({ prompt: { custom: '  ' } }).ok, true)
  const tooLong = sanitizePatch({ prompt: { custom: 'x'.repeat(501) } })
  assert.equal(tooLong.ok, false)
  assert.match(tooLong.error, /prompt\.custom/)
  assert.equal(sanitizePatch({ prompt: { custom: 'x'.repeat(500) } }).ok, true)
})

test('prompt 预览：按当前配置渲染人格块和用户模型块，并包含自定义补充', () => {
  const state = activeState()
  const preview = buildPromptPreview({ cfg: cfg('回答先给结论。'), state, now: T0.getTime() })
  assert.match(preview.persona, /【用户补充】\n回答先给结论。/)
  assert.match(preview.persona, /【格·记忆】你叫阿鱼/)
  assert.match(preview.user, /喜欢先听结论/)
  assert.equal(preview.generatedAt, T0.toISOString())
  const blank = buildPromptPreview({ cfg: cfg(''), state, now: T0.getTime() })
  assert.doesNotMatch(blank.persona, /【用户补充】/)
})

test('prompt 预览：seed 只有带补充的人格块，不产生用户模型块', () => {
  const preview = buildPromptPreview({ cfg: cfg('先问我怎么称呼。'), state: emptyState(), now: T0.getTime() })
  assert.match(preview.persona, /你还没有名字/)
  assert.match(preview.persona, /【用户补充】\n先问我怎么称呼。$/)
  assert.equal(preview.user, '')
})

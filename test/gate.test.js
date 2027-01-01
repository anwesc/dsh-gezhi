import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GATE, checkWrite, gateConfig, gateGuide } from '../src/gate.js'

test('太短的内容不写', () => {
  const r = checkWrite({ title: '改', content: '好' })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'short')
})

test('一次性的事拦下来', () => {
  const r = checkWrite({ title: '今天', content: '今天把列表页改完了' })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'one-off')
})

test('讲的是规矩就放行（含长期词）', () => {
  const r = checkWrite({ title: '发版', content: '以后每次发版都先跑 btctl 预检' })
  assert.equal(r.ok, true)
})

test('猜的、没原话，不写', () => {
  const r = checkWrite({ title: '口味', content: '感觉老大不喜欢吃辣' })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'vague')
})

test('猜的但抄了原话，放行', () => {
  const r = checkWrite({ title: '口味', content: '感觉他不吃辣', evidence: '我一点辣都不吃' })
  assert.equal(r.ok, true)
})

test('观察置信度太低又没证据，不写', () => {
  const r = checkWrite({ subject: 'user', content: '他习惯半夜干活', confidence: 0.3 })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'low-confidence')
})

test('force 与关掉门控都放行', () => {
  assert.equal(checkWrite({ content: '今天随手改了个颜色', force: true }).ok, true)
  assert.equal(checkWrite({ content: '今天随手改了个颜色', config: { enabled: false } }).ok, true)
})

test('gateConfig 从扁平配置读开关', () => {
  assert.deepEqual(gateConfig({ memory: { gateEnabled: false, gateMinConfidence: 0.5 } }), {
    enabled: false,
    minConfidence: 0.5,
    minContentChars: GATE.minContentChars,
  })
  assert.equal(gateConfig({}).minConfidence, GATE.minConfidence)
  assert.equal(gateConfig({}).enabled, true)
})

test('两套准则文案', () => {
  assert.match(gateGuide('self'), /一次性的事/)
  assert.match(gateGuide('self'), /persona_grow/)
  assert.match(gateGuide('user'), /原话/)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { EDITABLE } from '../src/settings.js'

/**
 * 三处必须一致：白名单（可写）、设置页（能改）、README 配置表（说能改）。
 * 任何一处漂移，用户看到的和实际能生效的就不是一回事。
 */
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

/** 只在配置文件里能改、故意不给 UI 的键 */
const NO_UI = new Set(['dataDir', 'deviceId'])

const uiKeys = () => new Set([...read('client/client.js').matchAll(/key: '([\w.]+)'/g)].map((match) => match[1]))
const readmeKeys = () => {
  // 只看「配置」那一节的表：心情、工具、事件那几张表不是可配项
  const text = read('README.md')
  const from = text.indexOf('## 配置')
  const to = text.indexOf('## 设置页')
  const section = from >= 0 && to > from ? text.slice(from, to) : ''
  return new Set([...section.matchAll(/^\| `([\w.]+)` \|/gm)].map((match) => match[1]))
}

test('settings: 白名单里的键都能在设置页改，或明确豁免', () => {
  const ui = uiKeys()
  const missing = Object.keys(EDITABLE).filter((key) => !ui.has(key) && !NO_UI.has(key))
  assert.deepEqual(missing, [])
})

test('settings: 设置页上的键都真的能写进配置', () => {
  const unknown = [...uiKeys()].filter((key) => !(key in EDITABLE))
  assert.deepEqual(unknown, [])
})

test('settings: README 配置表里写的键都真的能配', () => {
  const unknown = [...readmeKeys()].filter((key) => !(key in EDITABLE))
  assert.deepEqual(unknown, [])
})

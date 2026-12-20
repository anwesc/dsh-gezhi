#!/usr/bin/env node
/**
 * 把旧版折叠摘要拆回来源（给「记忆分工作区/全局」之前的旧数据用）。
 *
 * 旧版没有范围概念，跨项目的页也会折成一条摘要；升级后这种摘要按兜底规则算“全局”，
 * 常驻每个工作区的索引。这个脚本只挑「生效范围是 global、可恢复来源还跨了多个范围」的摘要，
 * 为每条追加一个 unfold 事件：来源解除 supersededBy、摘要软删（forgottenAt）。
 * 真正的全局摘要（来源都在全局）不会被选中；纯工作区摘要也不会。
 *
 * 用法：
 *   node scripts/unfold-legacy-digests.mjs                 # 只预览，不写任何东西
 *   node scripts/unfold-legacy-digests.mjs --apply         # 追加 unfold 事件并刷新 state 缓存
 *   node scripts/unfold-legacy-digests.mjs --data <数据目录> --device <设备id>
 *
 * 默认数据目录、设备 id 和半衰期读自 $DSH_HOME/personality.json（与插件一致）。
 * 幂等：执行后摘要已遗忘、不再是候选，重复跑不会重复追加。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadConfig } from '../src/config.js'
import { isValidDeviceId } from '../src/device.js'
import { appendEvent, localIso } from '../src/journal.js'
import { resolveHalfLifeHours } from '../src/mood.js'
import { loadState, saveState } from '../src/store.js'
import { buildUnfoldEvent, unfoldCandidates } from '../src/unfold.js'

function readDeviceId(dshHome) {
  const file = join(dshHome, 'personality', 'device.json')
  if (!existsSync(file)) return ''
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return isValidDeviceId(parsed?.id) ? parsed.id : ''
  } catch {
    return ''
  }
}

/**
 * 对一份数据目录做预览或实际拆回。
 * @returns {{candidates: object[], events: object[], applied: boolean, appended: number}}
 */
export function runUnfold(dataDir, { deviceId, apply = false, halfLifeHours, now = new Date() } = {}) {
  const options = { halfLifeHours }
  const before = loadState(dataDir, { forceRebuild: true, ...options })
  const candidates = unfoldCandidates(before.state)
  if (!apply || !candidates.length) return { candidates, events: [], applied: false, appended: 0 }
  if (!isValidDeviceId(deviceId)) throw new Error('缺少可用的 deviceId：--device 或 $DSH_HOME/personality/device.json')

  const events = candidates.map((candidate) => buildUnfoldEvent(candidate, deviceId, now))
  for (const event of events) appendEvent(dataDir, deviceId, event)

  // 立即重建并落一次缓存，让下一次读不用重放；缓存只是派生数据，即使没写成功也不影响真源。
  const after = loadState(dataDir, { forceRebuild: true, ...options })
  saveState(dataDir, after.state, after.scan, options)
  return { candidates, events, applied: true, appended: events.length }
}

function parseArgs(argv) {
  const opts = { apply: false, dataDir: '', deviceId: '', help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--apply') opts.apply = true
    else if (arg === '--dry-run') opts.apply = false
    else if (arg === '--help' || arg === '-h') opts.help = true
    else if (arg === '--data' || arg === '--data-dir') opts.dataDir = argv[++i] ?? ''
    else if (arg === '--device') opts.deviceId = argv[++i] ?? ''
    else throw new Error(`不认识的参数：${arg}`)
  }
  return opts
}

const USAGE = [
  '用法：node scripts/unfold-legacy-digests.mjs [--apply] [--data <目录>] [--device <设备id>]',
  '  默认只打印将要拆回的旧摘要；加 --apply 才追加 unfold 事件并刷新 state。',
].join('\n')

function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  if (opts.help) {
    console.log(USAGE)
    return
  }

  const cfg = loadConfig()
  const dataDir = resolve(opts.dataDir || cfg.dataDir)
  const deviceId = opts.deviceId || readDeviceId(cfg.dshHome)
  const halfLifeHours = resolveHalfLifeHours(cfg.mood?.halfLifeHours)
  const before = loadState(dataDir, { forceRebuild: true, halfLifeHours })
  const candidates = unfoldCandidates(before.state)

  console.log(`数据目录：${dataDir}`)
  console.log(`设备：${deviceId || '（未找到）'}    半衰期：${halfLifeHours} 小时`)
  if (!candidates.length) {
    console.log('没有需要拆回的旧摘要。')
    return
  }
  console.log(`\n找到 ${candidates.length} 条混了范围的旧摘要：`)
  for (const candidate of candidates) {
    console.log(`\n- ${candidate.path}`)
    for (const source of candidate.sources) console.log(`    ← ${source.path}  [${source.scope}]`)
  }

  if (!opts.apply) {
    console.log('\n（只预览，没有写入。确认后加 --apply 再跑一次。）')
    return
  }
  const result = runUnfold(dataDir, { deviceId, apply: true, halfLifeHours })
  console.log(`\n已追加 ${result.appended} 条 unfold 事件（${localIso(new Date())}），摘要已软删、来源已恢复。`)
  console.log('state 缓存已重建。在 DSH 里下一轮注入会按工作区重新取回这些来源。')
  console.log('回退：从数据目录的 journal 里删掉这次追加的 unfold 事件（或在 git 历史里还原 journal），再删除 state 缓存让它重放。')
}

const invoked = process.argv[1] ? resolve(process.argv[1]).toLowerCase() : ''
const self = fileURLToPath(import.meta.url).toLowerCase()
if (invoked === self) {
  try {
    main()
  } catch (error) {
    console.error(error?.stack || String(error))
    process.exitCode = 1
  }
}

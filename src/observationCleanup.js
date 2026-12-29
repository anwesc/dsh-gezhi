/**
 * 用户模型观察的自动清理：去重 + 过期。
 *
 * 只动「低置信度」观察（< 0.5）：已经较确定的一条都不自动删。
 * 删除走 observation-drop 事件，原文仍留在 journal 里，重放能重建当时的决定。
 */
import { isConfidentObservation } from './observations.js'

export const OBSERVATION_CLEANUP = {
  enabled: true,
  /** 低置信度观察多久没有新原话支持就清掉；0 表示不按时间清 */
  staleDays: 60,
  /** 一次最多清几条 */
  maxPerRun: 3,
  /** 两条观察正文的相似度到这个值就当重复 */
  similarAt: 0.45,
}

const DAY_MS = 24 * 60 * 60 * 1000

const normalize = (text) => String(text ?? '')
  .toLowerCase()
  .replace(/[\s`~!@#$%^&*()_\-+=[\]{};:'",.<>/?\\|，。；：、！？（）、“”‘’《》【】·…]/g, '')

function bigrams(text) {
  const value = normalize(text)
  const counts = new Map()
  for (let index = 0; index < value.length - 1; index += 1) {
    const gram = value.slice(index, index + 2)
    counts.set(gram, (counts.get(gram) ?? 0) + 1)
  }
  return { length: Math.max(0, value.length - 1), counts }
}

/** 两条观察正文的二元组 Dice 相似度（0–1）；中文不分词也能比。 */
export function observationSimilarity(a, b) {
  const left = bigrams(a)
  const right = bigrams(b)
  if (!left.length || !right.length) return 0
  let shared = 0
  for (const [gram, count] of left.counts) shared += Math.min(count, right.counts.get(gram) ?? 0)
  return (2 * shared) / (left.length + right.length)
}

function rank(item) {
  return [
    Number(item.confidence ?? 0),
    Number(item.count ?? 0),
    Date.parse(item.updatedAt ?? item.at ?? '') || 0,
    String(item.value ?? '').length,
  ]
}

/** 留下更可信、被支持更多、更新、信息更多的那条；平手按 key 字典序保证稳定。 */
function better(a, b) {
  const left = rank(a)
  const right = rank(b)
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index]
  }
  return String(a.key) < String(b.key)
}

/**
 * @returns {{ drops: Array<{key: string, reason: 'duplicate'|'stale', mergedInto?: string}> }}
 */
export function planObservationCleanup(state, nowMs = Date.now(), options = {}) {
  const cfg = { ...OBSERVATION_CLEANUP, ...options }
  if (cfg.enabled === false) return { drops: [] }
  const observations = Object.values(state?.observations ?? {})
    .filter((item) => item && item.key)
    .sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0))
  const kept = []
  const drops = []
  for (const item of observations) {
    if (isConfidentObservation(item)) {
      kept.push(item)
      continue
    }
    const match = kept.find((other) => observationSimilarity(item.value, other.value) >= cfg.similarAt)
    if (match) {
      drops.push({ key: item.key, reason: 'duplicate', mergedInto: match.key })
      continue
    }
    kept.push(item)
  }
  if (Number(cfg.staleDays) > 0) {
    for (const item of kept) {
      if (isConfidentObservation(item)) continue
      const ts = Date.parse(item.updatedAt ?? item.at ?? '')
      if (!Number.isFinite(ts)) continue
      if (nowMs - ts < Number(cfg.staleDays) * DAY_MS) continue
      drops.push({ key: item.key, reason: 'stale' })
    }
  }
  return { drops: drops.slice(0, Math.max(0, Number(cfg.maxPerRun) || 0)) }
}

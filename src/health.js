/**
 * 记忆健康：给「现在的记忆库」做一次体检，出个 0–100 的分数和几条可执行的建议。
 *
 * 只看重放后的状态，不读盘、不发请求——所以设置页每刷新一次就是最新的，
 * 和 dsh-memory lint 那些事后脚本不同，这里没有「跑没跑过」的问题。
 */
import { MEMORY, isVisible, memoryStats, strengthOf } from './memory.js'
import { buildMemoryView } from './memoryView.js'
import { OBSERVATION, observationList } from './observations.js'

export const HEALTH = {
  staleDays: 90,
  staleStrength: 0.4,
  lonelyWarn: 0.4,
  observationWarn: 40,
  confidentMin: 0.5,
  /** 带合格原话的观察占比低于这个数才提醒 */
  evidenceMin: 0.8,
  foldWarn: 0.5,
  /** 被推翻的条目占比超过这个数，提醒清理 */
  invalidWarn: 0.2,
  indexQueueWarn: 3, // 排队超过这么多才当病：索引本来就比页少，差一两条是常态
}

const DAY = 86400000

const pct = (value) => `${Math.round(value * 100)}%`

const gradeOf = (score) => {
  if (score >= 85) return '健康'
  if (score >= 70) return '还行'
  if (score >= 50) return '偏乱'
  return '该整理了'
}

/**
 * @param {object} state 重放后的状态
 * @param {number} [nowMs]
 * @param {{ memory?: object }} [options]
 */
export function buildHealth(state, nowMs = Date.now(), options = {}) {
  const memory = { ...MEMORY, ...(options.memory ?? {}) }
  const stats = memoryStats(state)
  const visible = Object.values(state?.pages ?? {}).filter((page) => isVisible(page))
  const observations = observationList(state)
  const checks = []

  if (visible.length === 0) {
    return {
      score: 100,
      grade: '还没开始',
      checks: [{ id: 'empty', label: '还没有记忆', ok: true, detail: '先记两页，这里才有东西可看。' }],
      freshness: { today: 0, week: 0, month: 0, quarter: 0, older: 0, never: 0 },
      stale: [],
      size: { pages: 0, observations: observations.length, chars: 0 },
    }
  }

  // 1) 索引是不是被塞满了 —— 塞满说明该折叠了，不然每轮都在挤预算。
  // 健康检查看全库，但每个范围各算各的预算（和「记忆索引」视图一致）。
  const view = buildMemoryView(state, nowMs, { memory })
  // 预算刚好用满不算问题；有「同样够格」的页被挤掉才值得提醒。
  const indexHidden = view.total.omitted
  const queueWarn = Math.max(1, Number(memory.indexQueueWarn ?? HEALTH.indexQueueWarn))
  checks.push({
    id: 'index',
    label: '索引预算',
    ok: indexHidden <= queueWarn,
    detail: (() => {
      const globalScope = view.scopes.find((item) => item.scope === 'global')
      const workspaces = view.scopes.filter((item) => item.scope === 'workspace')
      const globalChars = globalScope?.usedChars ?? 0
      const workspaceChars = workspaces.reduce((sum, item) => sum + item.usedChars, 0)
      const total = `全局 ${globalChars}/${memory.globalMaxChars} 字 + ${workspaces.length} 个工作区 ${workspaceChars}/${workspaces.length * memory.indexMaxChars} 字`
      return indexHidden === 0
        ? `索引够格的都在里面（${total}）。`
        : indexHidden <= queueWarn
          ? `${indexHidden} 条在排队（${total}；正常，超过 ${queueWarn} 条才提醒）。`
          : `${indexHidden} 条够格的在排队（${total}）：折叠旧的，或把上限调高。`
    })(),
  })

  // 2) 关系：孤点太多说明记得散，召回时带不出上下文。
  const lonelyShare = stats.visible ? stats.isolated / stats.visible : 0
  checks.push({
    id: 'links',
    label: '页间关系',
    ok: lonelyShare <= HEALTH.lonelyWarn,
    detail: lonelyShare === 0
      ? '每一页都连上了。'
      : `${stats.isolated}/${stats.visible} 页是孤点（${pct(lonelyShare)}），记的时候顺手写 links。`,
  })

  // 3) 新鲜度：多久没更新了 —— 全是很久以前的页，说明只在吃老本。
  const freshness = { today: 0, week: 0, month: 0, quarter: 0, older: 0, never: 0 }
  for (const page of visible) {
    const ts = Date.parse(page.updatedAt ?? page.at ?? '')
    if (!Number.isFinite(ts)) {
      freshness.never += 1
      continue
    }
    const days = (nowMs - ts) / DAY
    if (days < 1) freshness.today += 1
    else if (days <= 7) freshness.week += 1
    else if (days <= 30) freshness.month += 1
    else if (days <= 90) freshness.quarter += 1
    else freshness.older += 1
  }
  const freshShare = visible.length
    ? Math.min(1, (freshness.today + freshness.week + freshness.month + freshness.quarter) / visible.length)
    : 0
  checks.push({
    id: 'fresh',
    label: '新鲜度',
    ok: freshShare >= 0.5,
    detail: `90 天内更新过的占 ${pct(freshShare)}，更早的 ${freshness.older} 页。`,
  })

  // 4) 整理页别占太多 —— 折叠是为了省预算，不是为了把记忆压成渣。
  const foldShare = stats.visible ? (stats.folded ?? 0) / stats.visible : 0
  checks.push({
    id: 'fold',
    label: '整理比例',
    ok: foldShare <= HEALTH.foldWarn,
    detail: `整理页 ${stats.folded ?? 0}/${stats.visible}（${pct(foldShare)}）。`,
  })

  // 5) 用户模型：观察太多会喧宾夺主，没原话的等于瞎猜。
  // 首次观察就是 0.45 的「待确认」，置信度只作展示，不拿它当病。
  const confident = observations.filter((item) => (item.confidence ?? 0) >= HEALTH.confidentMin).length
  const confidenceShare = observations.length ? confident / observations.length : 1
  const withEvidence = observations.filter(
    (item) => String(item.evidence ?? '').trim().length >= OBSERVATION.minEvidenceChars,
  ).length
  const evidenceShare = observations.length ? withEvidence / observations.length : 1
  const observationOk = observations.length <= HEALTH.observationWarn && evidenceShare >= HEALTH.evidenceMin
  checks.push({
    id: 'observations',
    label: '用户模型',
    ok: observationOk,
    detail: observations.length === 0
      ? '还没有观察，画像还是空的。'
      : (() => {
          const head = `${observations.length} 条观察，较确定 ${confident} 条（${pct(confidenceShare)}），带原话 ${withEvidence}/${observations.length}`
          if (observationOk) return `${head}。`
          const hints = []
          if (observations.length > HEALTH.observationWarn) hints.push(`超过 ${HEALTH.observationWarn} 条，删掉过时或重复的`)
          if (evidenceShare < HEALTH.evidenceMin) hints.push(`${observations.length - withEvidence} 条没有合格原话，核对或删掉`)
          return `${head}：${hints.join('；')}。`
        })(),
  })

  // 6) 失效条目：被推翻的还留在册上，说明该清理或重写。
  const invalidCount = stats.invalid ?? 0
  const invalidShare = stats.total ? invalidCount / stats.total : 0
  checks.push({
    id: 'invalid',
    label: '失效条目',
    ok: invalidShare <= HEALTH.invalidWarn,
    detail: invalidCount === 0 ? '没有被推翻的条目。' : `${invalidCount} 条已失效（占 ${pct(invalidShare)}）：确认不要了就 persona_forget，或在原 path 上重写。`,
  })

  const weights = { index: 15, links: 20, fresh: 20, fold: 10, observations: 20, invalid: 15 }
  let score = 0
  for (const check of checks) {
    const weight = weights[check.id] ?? 0
    score += check.ok ? weight : Math.round(weight * 0.4)
  }

  const stale = visible
    .map((page) => {
      const ts = Date.parse(page.updatedAt ?? page.at ?? '')
      const days = Number.isFinite(ts) ? Math.floor((nowMs - ts) / DAY) : null
      return { path: page.path, title: page.title ?? page.path, days, strength: strengthOf(page, nowMs, memory) }
    })
    .filter((item) => (item.days === null || item.days >= HEALTH.staleDays) && item.strength < HEALTH.staleStrength)
    .sort((a, b) => a.strength - b.strength)
    .slice(0, 5)

  return {
    score: Math.max(0, Math.min(100, score)),
    grade: gradeOf(score),
    checks,
    freshness,
    stale,
    size: {
      pages: stats.visible,
      observations: observations.length,
      chars: visible.reduce((sum, page) => sum + String(page.content ?? '').length + String(page.gist ?? '').length, 0),
    },
  }
}

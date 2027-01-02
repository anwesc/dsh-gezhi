/**
 * 自动巩固：回合结束、安静一阵之后做三件事。
 * - basis：巡带依据的记忆，文件/符号没了或变了就让模型复核
 * - distill：把冷下来的旧记忆压成一条摘要（每日限次，次数落盘）
 * - defrag：索引排队时的确定性合并，不调模型
 *
 * 只通过 record() 写事件；模型不可用就安静退出，绝不写半条。
 */
import { join } from 'node:path'
import { BASIS, buildReviewPrompt, checkBasis, parseReview, pickChecks } from '../basis.js'
import { DISTILL, buildDistillPrompt, buildFoldDraft, nextCounter, parseDistill, pickCandidates } from '../distill.js'
import {
  FOLD_BUDGET, foldBudgetExceeded, foldMergeLines, pickExpiredWorklogFolds, pickFoldMerge,
} from '../foldBudget.js'
import { foldCandidates, isVisible, memoryIndex, memoryStats, strengthOf, subjectOf, truncate } from '../memory.js'
import { readJson, writeJsonAtomic } from '../store.js'
import { layoutPaths } from '../layout.js'
import { pageScope, parseTargetScope, scopeKeyOf } from '../scope.js'
import { unfoldCandidates } from '../unfold.js'
import { backgroundModelSlotOf } from './modelSlot.js'
import { createUsageLedger } from './usageLedger.js'

const MODEL_TIMEOUT_MS = 60 * 1000
const DEFRAG_COOLDOWN_MS = 30 * 60_000

/**
 * 取后台任务用的模型：优先当前会话正在用的模型，取不到再退回宿主默认模型。
 * 默认模型可能没配好或不可用，而主会话能跑说明会话自己的选择是通的。
 */
export function pickModel(ctx, agent) {
  const llm = ctx.get?.('llm')
  let selection
  try {
    selection = agent?.model?.current?.()
  } catch {
    selection = undefined
  }
  if (!selection) selection = ctx.get?.('agentDefaultModel')?.currentSelection?.()
  const provider = selection?.provider ?? selection?.selection?.provider
  const model = selection?.model ?? selection?.selection?.model
  const reasoningEffort = selection?.reasoningEffort ?? selection?.selection?.reasoningEffort
  if (!llm?.stream || !provider || !model) return null
  const slot = backgroundModelSlotOf(ctx)
  return {
    llm, provider, model,
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(slot ? { slot } : {}),
  }
}

/**
 * 准备一次后台调用：有辅助模型槽位时按槽位选出来的路由和推理强度走
 * （prepareCall 解析模型能力并落定推理等级），没有槽位就用原样的会话/默认模型。
 */
async function prepareTargetCall(target, { maxTokens, temperature, signal }) {
  const route = {
    provider: target.provider,
    model: target.model,
    ...(target.reasoningEffort !== undefined ? { reasoningEffort: target.reasoningEffort } : {}),
  }
  const controls = {
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
  }
  if (target.slot && typeof target.slot.resolve === 'function' && typeof target.llm?.prepareCall === 'function') {
    const selected = await target.slot.resolve(route, signal)
    const call = await target.llm.prepareCall(
      { ...selected.route, ...controls },
      signal,
      selected.configure,
    )
    return {
      config: { ...call.config, ...(temperature !== undefined ? { temperature } : {}) },
      stream: (options) => call.stream(options),
    }
  }
  return {
    config: { ...route, ...controls },
    stream: (options) => target.llm.stream(options),
  }
}

/**
 * 流式跑一次，拼出正文与诊断信息；超时由 AbortController 兜底。
 * 带推理的模型会先发 reasoning-delta 再发 text-delta；这里只把 text-delta 当正文，
 * 但记下 reasoningChars / finish，方便后台任务排查「为什么一个字都没拿到」。
 */
export async function completeWithMeta(target, { system, user, maxTokens, temperature, purpose, ledger, task, manual = false, signal, isActive, onStarted }) {
  const ensureActive = () => {
    signal?.throwIfAborted()
    if (isActive && !isActive()) throw new DOMException('整理任务已取消', 'AbortError')
  }
  ensureActive()
  ledger?.check(task, manual)
  let settle
  let failed = true
  let input = null
  let output = null
  const controller = new AbortController()
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const timer = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS)
  try {
    let text = ''
    let reasoningChars = 0
    let finish = null
    let failure = null
    const chunkTypes = {}
    const prepared = await prepareTargetCall(target, { maxTokens, temperature, signal: requestSignal })
    ensureActive()
    controller.signal.throwIfAborted()
    // 模型准备不计请求。准备期间其它任务可能已用完额度，发起流前在事务中重新检查。
    settle = ledger?.begin(task, manual)
    onStarted?.(settle?.startedAt ?? Date.now())
    for await (const chunk of prepared.stream({
      ...prepared.config,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
      signal: requestSignal,
      purpose,
    })) {
      const type = chunk?.type ?? 'unknown'
      chunkTypes[type] = (chunkTypes[type] ?? 0) + 1
      if (type === 'usage') {
        // DSH 的 usage 是整次调用的快照；缓存与未缓存输入互斥，推理不再另加。
        const { inputTokens, cacheReadTokens = 0, cacheWriteTokens = 0, outputTokens } = chunk.usage ?? {}
        const valid = n => Number.isSafeInteger(n) && n >= 0
        if ([inputTokens, cacheReadTokens, cacheWriteTokens].every(valid)) input = inputTokens + cacheReadTokens + cacheWriteTokens
        if (valid(outputTokens)) output = outputTokens
      } else if (type === 'text-delta') text += chunk.text ?? ''
      else if (type === 'reasoning-delta') reasoningChars += String(chunk.text ?? '').length
      else if (type === 'finish') {
        finish = chunk.reason?.kind ?? chunk.reason ?? null
        failure = chunk.reason?.failure ?? null
      }
    }
    if (finish === 'error' || finish === 'aborted') {
      const reason = failure?.message ?? failure?.code ?? '未知原因'
      const code = failure?.code ?? finish
      const error = new Error(`模型流结束于 ${finish}：${reason}（${code}）`)
      error.code = code
      if (failure?.status !== undefined) error.status = failure.status
      error.failure = failure
      throw error
    }
    controller.signal.throwIfAborted()
    failed = false
    ensureActive()
    return { text, reasoningChars, finish, chunkTypes }
  } finally {
    clearTimeout(timer)
    settle?.({ input, output, failed })
  }
}

/** 只要正文的调用方（观察整理 / 自动巩固 / 依据核对）走这里。 */
export async function complete(target, options) {
  return (await completeWithMeta(target, options)).text
}

/**
 * @param {object} ctx cordis 上下文（取 llm / agentDefaultModel）
 * @param {{ cfg: object, dataDir: string, refresh: () => any, record: (draft: object) => any, log: any }} deps
 */
export function createConsolidation(ctx, { cfg, dataDir, refresh, record, log, ledger = createUsageLedger({ cfg, dataDir, log }) }) {
  const lifetime = new AbortController()
  let idleVersion = 0
  let preparingBasis = null
  let preparingDistill = null
  const active = task => !lifetime.signal.aborted && cfg.enabled !== false && cfg.background?.enabled !== false && cfg[task]?.enabled !== false
  const distillFile = layoutPaths(dataDir).distill
  const maintenanceFile = join(layoutPaths(dataDir).runtimeDir, 'maintenance.json')
  const stored = readJson(maintenanceFile, {})
  const times = { basis: stored?.basis, compact: stored?.compact }
  const startedAt = Date.now()
  const stats = {
    distill: { pending: 0, reason: '等待检查', lastAt: readJson(distillFile, {})?.at ?? null },
    basis: { pending: 0, reason: '等待检查', lastAt: times.basis ?? null },
  }
  function stamp(key, at) {
    times[key] = new Date(at).toISOString()
    try { writeJsonAtomic(maintenanceFile, times) } catch (error) {
      log.warn?.(`[personality] 维护时间保存失败：${error.message}`)
    }
  }
  function status() {
    const view = { distill: { ...stats.distill }, basis: { ...stats.basis } }
    for (const key of Object.keys(view)) if (cfg[key]?.enabled === false) view[key].reason = '已关闭'
    return view
  }
  // 仅在最后一个额度时核实候选。不能在这里调用 distillPlan 或递归检查账本。
  function maintenanceDue() {
    const due = []
    if (lifetime.signal.aborted || (!distillTimer && !preparingDistill && !preparingBasis)) return due
    try {
      if (!pickModel(ctx, lastAgent)) return due
      if (active('distill') && (distillTimer || preparingDistill) && Number(cfg.distill?.idleMinutes ?? DISTILL.idleMinutes) > 0) {
        const state = refresh().state
        if (!foldBudgetExceeded(state) && pickCandidates(state, Date.now(), cfg.distill ?? {}).length >= (cfg.distill?.minCandidates ?? DISTILL.minCandidates)) due.push('distill')
      }
      if (preparingBasis?.()) due.push('basis')
    } catch { /* 无法确认维护需求时不占最后一额 */ }
    return due
  }
  let distillTimer = null
  let distillBusy = false
  let basisTimer = null
  let basisBusy = false
  let lastAutoDefragAt = 0
  /** 最近一个回合结束的会话：整理任务优先用它在用的模型，取不到才退回宿主默认模型。 */
  let lastAgent = null

  /** 旧标签合并用的确定性摘要行（不调模型） */
  function defragLines(pages) {
    const lines = []
    for (const page of pages) {
      const text = truncate(`${page.title ?? page.path}：${page.gist ?? page.content ?? ''}`.replace(/\s+/g, ' '), 56)
      if (text && !lines.includes(text)) lines.push(text)
    }
    return lines
  }

  /** 旧版混范围摘要（生效范围 global、来源跨多个范围）自动拆回来源。 */
  function autoUnfoldLegacy() {
    const candidates = unfoldCandidates(refresh().state).slice(0, 3)
    for (const candidate of candidates) {
      record({
        kind: 'unfold',
        path: candidate.path,
        from: candidate.sources.map((item) => item.path),
        why: '旧摘要混合了多个记忆范围，自动拆回来源',
      })
      log.info?.(`[personality] 自动拆回旧摘要 ${candidate.path}`)
    }
    return candidates.length
  }

  /**
   * 整理页占比超过预算（默认 50%）时，同范围内把多条整理页合成一条。
   * 规则合并，不调模型；不同范围绝不混进同一条。
   * 至少 20 条可见摘要，24 小时内最多处理一批，每批不超过两组。
   */
  function autoCompactFolds() {
    const now = Date.now()
    if (now - Date.parse(times.compact) < FOLD_BUDGET.cooldownMs) return 0
    let rounds = 0
    for (let round = 0; round < FOLD_BUDGET.maxRoundsPerRun; round += 1) {
      const state = refresh().state
      if (!foldBudgetExceeded(state) || memoryStats(state).folded < FOLD_BUDGET.minVisibleFolds) break
      const picked = pickFoldMerge(state, now)
      if (!picked || picked.pages.length < 2) break
      const lines = foldMergeLines(picked.pages, cfg.distill ?? {})
      if (lines.length < 2) break
      const draft = buildFoldDraft(state, picked.pages, lines, now, cfg.distill)
      const tags = new Set(
        picked.pages.flatMap((page) => (page.tags ?? []).map((tag) => String(tag).trim())).filter(Boolean),
      )
      const title = tags.size > 1 ? truncate(`整理页汇总（${picked.pages.length} 条）`, 40) : draft.title
      record({ ...draft, title, why: 'auto-fold-budget' })
      if (!rounds) stamp('compact', now)
      log.info?.(`[personality] 整理页占比过高，自动合并 ${picked.pages.length} 条整理页到 ${draft.into}`)
      rounds += 1
    }
    return rounds
  }

  /** 超过保留期的工作记录整理页自动归档：软删（forget 事件），原文仍留在 journal。 */
  function autoArchiveWorklogFolds() {
    const retainDays = Number(cfg.worklog?.digestRetainDays ?? FOLD_BUDGET.digestRetainDays)
    if (!(retainDays > 0)) return 0
    const expired = pickExpiredWorklogFolds(refresh().state, Date.now(), { digestRetainDays: retainDays })
    for (const page of expired) {
      record({
        kind: 'forget',
        path: page.path,
        why: `自动归档：工作记录摘要超过保留期（${retainDays} 天）`,
      })
      log.info?.(`[personality] 工作记录摘要超过 ${retainDays} 天，自动归档 ${page.path}`)
    }
    return expired.length
  }

  function armBasisCheck() {
    if (lifetime.signal.aborted) return
    const options = { ...BASIS, ...(cfg.basis ?? {}) }
    if (basisTimer) clearTimeout(basisTimer)
    basisTimer = null
    if (options.enabled === false) return
    const run = () => {
      basisTimer = null
      void runBasisCheck().catch(error => log.warn?.(`[personality] 依据检查失败：${error.message}`))
    }
    const now = Date.now()
    const anchor = Math.min(Date.parse(times.basis) || startedAt, now)
    const delay = anchor + Number(options.checkMinutes) * 60_000 - now
    if (delay <= 0) return run()
    if (!basisBusy && !stats.basis.pending) stats.basis.reason = '等待下次检查'
    basisTimer = setTimeout(run, delay)
    basisTimer.unref?.()
  }

  /**
   * 巡一遍带依据的记忆：文件在不在、符号还在不在、文件动没动过。
   * 只写「状态变了」的事件，不写流水；missing 只标记不判死（可能只是换了台机器）。
   */
  async function runBasisCheck() {
    if (basisBusy || lifetime.signal.aborted) return
    const options = { ...BASIS, ...(cfg.basis ?? {}) }
    if (options.enabled === false) return
    basisBusy = true
    const report = stats.basis
    report.reason = '检查中'
    report.pending = 0
    try {
      const pages = pickChecks(refresh().state, Date.now(), { ...options, requireBound: true })
      const dirty = []
      for (const page of pages) {
        let checked
        try {
          checked = checkBasis(page, { limits: options })
        } catch (error) {
          log.warn?.(`[personality] 核对依据失败：${error.message}`)
          continue
        }
        if (checked.state === 'none') continue
        if (checked.state !== (page.basisState ?? null)) {
          record({ kind: 'basis-check', path: page.path, state: checked.state })
        }
        if (checked.state === 'gone' || checked.state === 'changed') dirty.push({ page, checked })
      }
      stamp('basis', Date.now())
      report.lastAt = times.basis
      report.pending = dirty.length
      const reviews = Number(options.checkMinutes) === 0 ? 0 : Math.max(0, Math.floor(Number(options.maxReviews) || 0))
      report.reason = dirty.length ? '仅本地检查' : '无需复核'
      if (!dirty.length || !reviews) return
      const target = pickModel(ctx, lastAgent)
      if (!target) { report.reason = '模型不可用'; return }
      report.reason = '复核中'
      let index = 0
      for (const { page, checked } of dirty.slice(0, reviews)) {
        const currentIndex = index++
        const basisAt = page.basis.at
        const isActive = () => {
          if (!active('basis') || Number(cfg.basis?.checkMinutes ?? BASIS.checkMinutes) <= 0 || currentIndex >= Number(cfg.basis?.maxReviews ?? BASIS.maxReviews)) return false
          const pages = refresh().state.pages
          const current = Array.isArray(pages) ? pages.find(p => p.path === page.path) : pages?.[page.path]
          return !!current && isVisible(current) && current.basis?.at === basisAt && current.basis?.path === page.basis.path
        }
        if (!isActive()) break
        try {
          preparingBasis = isActive
          let requestedAt
          const { system, user } = buildReviewPrompt(page, checked, options)
          const text = await complete(target, { system, user, maxTokens: 200, temperature: 0, purpose: 'personality-basis', ledger, task: 'basis',
            signal: lifetime.signal, isActive, onStarted: ms => { requestedAt = ms; preparingBasis = null } })
          if (!isActive()) break
          const verdict = parseReview(text)
          if (verdict.decision === 'keep') {
            // 记下“这次文件状态已经复核过”：更新依据时间点，下一轮才不会把同一页当成 changed 反复送审
            record({ kind: 'basis-check', path: page.path, state: 'ok', basis: { ...page.basis, at: Date.now() } })
          } else if (verdict.decision === 'update') {
            record({ kind: 'basis-check', path: page.path, state: 'ok', basis: { ...verdict.basis, repo: page.basis.repo } })
          } else if (verdict.decision === 'drop') {
            record({ kind: 'invalidate', path: page.path, why: `依据没了：${verdict.why}`.slice(0, 200) })
          } else {
            // 模型没给出可解析的结论：只更新核对时间，不改依据
            record({ kind: 'basis-check', path: page.path, state: checked.state })
          }
          if (['keep', 'update', 'drop'].includes(verdict.decision)) {
            report.pending--
            ledger.markEffective?.('basis', requestedAt)
          }
          log.info?.(`[personality] 核对依据：${page.path} → ${verdict.decision}`)
        } catch (error) {
          if (error.name === 'AbortError' || lifetime.signal.aborted) { report.reason = '复核取消'; break }
          if (error.code === 'BUDGET_BLOCKED') { report.reason = error.message; break }
          report.reason = '复核失败'
          log.warn?.(`[personality] 复核依据失败（没改任何东西）：${error.message}`)
        } finally {
          preparingBasis = null
        }
      }
      if (report.reason === '复核中') report.reason = report.pending ? '等待下次复核' : '复核完成'
    } catch (error) {
      report.reason = '检查失败'
      throw error
    } finally {
      basisBusy = false
    }
  }

  /**
   * 索引排队时的确定性整理：没调模型也能腾位置。
   * 只在「有页进不了索引」时，挑同标签里最冷的一组合成 digest 页，原页标记被取代。
   */
  function autoDefragIndex() {
    if (cfg.memory?.autoDefrag === false) return
    const now = Date.now()
    if (lastAutoDefragAt && now - lastAutoDefragAt < DEFRAG_COOLDOWN_MS) return
    const state = refresh().state
    if (foldBudgetExceeded(state)) return
    // 索引排队要按全局 + 所有工作区一起看，否则别的项目堵住了也发现不了
    const index = memoryIndex(state, now, '', { ...cfg.memory, scope: 'all' })
    if (index.candidates <= index.selected.length) return

    const inIndex = new Set(index.selected.map((entry) => entry.path))
    const groups = new Map()
    for (const page of Object.values(state.pages ?? {})) {
      if (!page?.path || inIndex.has(page.path)) continue
      if (!isVisible(page)) continue
      if (page.kind === 'fold' || page.source === 'digest') continue
      if (page.salience === 1 || page.pinned) continue
      const tag = (page.tags ?? []).map((item) => String(item).trim()).find(Boolean)
      if (!tag) continue
      const key = `${scopeKeyOf(pageScope(page, state.pages))}\u0000${subjectOf(page)}\u0000${tag}`
      const list = groups.get(key) ?? []
      list.push(page)
      groups.set(key, list)
    }

    const group = [...groups.entries()]
      .filter(([, pages]) => pages.length >= 2)
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0]
    if (!group) return

    const picked = group[1]
      .sort((a, b) => strengthOf(a, now, cfg.memory) - strengthOf(b, now, cfg.memory))
      .slice(0, 4)
    const lines = defragLines(picked)
    if (lines.length < 2) return

    const draft = buildFoldDraft(state, picked, lines, now, cfg.distill)
    record({ ...draft, why: 'auto-queue' })
    lastAutoDefragAt = now
    log.info?.(`[personality] 索引排队，自动合并 ${picked.length} 条到 ${draft.into}`)
  }

  function cancelIdle() {
    idleVersion++
    preparingDistill = null
    if (distillTimer) clearTimeout(distillTimer)
    distillTimer = null
    if (stats.distill.reason === '等待空闲') stats.distill.reason = '对话进行中'
  }

  function distillPlan() {
    const options = { ...DISTILL, ...(cfg.distill ?? {}) }
    const report = stats.distill
    report.pending = 0
    if (options.enabled === false) { report.reason = '已关闭'; return }
    const now = Date.now()
    const state = refresh().state
    if (foldBudgetExceeded(state)) { report.reason = '摘要占比过高'; return }
    let pages = pickCandidates(state, now, options)
    report.pending = pages.length
    if (pages.length < options.minCandidates) { report.reason = '候选不足'; return }
    // 全局溢出仅改变本次优先级，不再额外触发即时请求。
    const index = memoryIndex(state, now, '', { ...cfg.memory, scope: 'global' })
    if (index.candidates > index.selected.length) {
      const global = pickCandidates(state, now, { ...options, scope: 'global' })
      if (global.length >= options.minCandidates) pages = global
    }
    report.pending = pages.length
    if (!pickModel(ctx, lastAgent)) { report.reason = '模型不可用'; return }
    try { ledger.check('distill') } catch (error) {
      if (error.code !== 'BUDGET_BLOCKED') throw error
      report.reason = error.message
      return
    }
    return { pages, options, now }
  }

  function armDistill() {
    if (lifetime.signal.aborted) return false
    cancelIdle()
    if (distillBusy) return false
    const minutes = Number(cfg.distill?.idleMinutes ?? DISTILL.idleMinutes)
    if (!(minutes > 0)) { stats.distill.reason = '空闲调度已关闭'; return false }
    if (!distillPlan()) return false
    stats.distill.reason = '等待空闲'
    distillTimer = setTimeout(() => {
      distillTimer = null
      void runDistill().catch(error => log.warn?.(`[personality] 自动巩固失败：${error.message}`))
    }, minutes * 60 * 1000)
    distillTimer.unref?.()
    return true
  }

  /**
   * 把一批候选交给宿主模型压成摘要；调用方负责置 distillBusy。
   * counter 传 null 表示手动整理，不占自动巩固的每日次数。
   */
  async function distillPages(pages, options, now, counter) {
    const version = idleVersion
    const sources = pages.map(({ path, updatedAt, at }) => ({ path, updatedAt, at }))
    const isActive = () => {
      if (lifetime.signal.aborted || (counter && (!active('distill') || version !== idleVersion))) return false
      const current = refresh().state.pages
      return sources.every(({ path, updatedAt, at }) => {
        const page = current?.[path]
        return !!page && isVisible(page) && !page.pinned && page.salience !== 1 && page.updatedAt === updatedAt && page.at === at
      })
    }
    const target = pickModel(ctx, lastAgent)
    if (!target) {
      return { ok: false, code: 'no-model', message: '没有可用的模型，当前无法生成摘要' }
    }
    try {
      const { system, user } = buildDistillPrompt(pages, options)
      let requestedAt
      if (counter) preparingDistill = isActive
      const text = await complete(target, { system, user, maxTokens: 600, temperature: 0.3, purpose: 'personality-distill', ledger, task: 'distill', manual: counter === null,
        signal: lifetime.signal, isActive, onStarted: ms => { requestedAt = ms; preparingDistill = null } })
      if (!isActive()) return { ok: false, code: 'cancelled', message: '候选或任务状态已变化' }
      const lines = parseDistill(text, options)
      if (lines.length < 2) {
        return { ok: false, code: 'failed', message: '模型没有给出可用的摘要，什么也没改' }
      }
      const draft = buildFoldDraft(refresh().state, pages, lines, now, options)
      record(draft)
      ledger.markEffective?.('distill', requestedAt)
      stats.distill.lastAt = new Date(now).toISOString()
      stats.distill.reason = '整理完成'
      stats.distill.pending = 0
      if (counter) writeJsonAtomic(distillFile, nextCounter(counter, now))
      log.info?.(`[personality] ${counter ? '自动巩固' : '手动整理'}了 ${pages.length} 条旧记忆 → ${draft.title}`)
      return {
        ok: true,
        code: 'done',
        mode: 'distill',
        message: `把 ${pages.length} 条旧记忆整理成了「${draft.title}」`,
        pages: pages.length,
        into: draft.into,
      }
    } catch (error) {
      if (error.name === 'AbortError' || lifetime.signal.aborted) return { ok: false, code: 'cancelled', message: '整理已取消' }
      if (error.code === 'BUDGET_BLOCKED') return { ok: false, code: 'budget', message: error.message }
      log.warn?.(`[personality] 自动巩固失败（没写任何东西）：${error.message}`)
      return { ok: false, code: 'failed', message: `整理失败：${error.message}` }
    } finally {
      preparingDistill = null
    }
  }

  /** 到期后重新挑选，避免等待期间已删除、被固定的页仍被送审。 */
  async function runDistill() {
    if (distillBusy || lifetime.signal.aborted) return
    const plan = distillPlan()
    if (!plan) return
    const { pages, options, now } = plan
    const counter = readJson(distillFile, {})
    distillBusy = true
    stats.distill.reason = '整理中'
    try {
      const result = await distillPages(pages, options, now, counter)
      if (!result.ok) stats.distill.reason = result.code === 'failed' ? '整理失败' : result.message
      return result
    } finally {
      distillBusy = false
    }
  }

  /**
   * 设置页「整理这个范围」：只动一个全局或工作区，不碰别的范围。
   * 候选够多就先用模型蒸馏（手动不受自动开关/每日次数限制）；
   * 不够或没有模型时退回确定性同标签合并；都没有就如实说没有可整理的。
   */
  async function organizeScope(target) {
    if (lifetime.signal.aborted) return { ok: false, code: 'cancelled', message: '整理已取消' }
    const goal = parseTargetScope(target?.scope, target?.workspace)
    if (!goal) return { ok: false, code: 'invalid', message: '不认识的范围' }
    if (distillBusy) return { ok: false, code: 'busy', message: '正在整理，稍等一下再点' }
    const now = Date.now()
    const options = { ...DISTILL, ...(cfg.distill ?? {}) }
    let pages = []
    try {
      pages = pickCandidates(refresh().state, now, { ...options, scope: goal.scope, workspace: goal.workspace ?? undefined })
    } catch (error) {
      log.warn?.(`[personality] 巩固挑选失败：${error.message}`)
      return { ok: false, code: 'failed', message: `整理失败：${error.message}` }
    }
    let modelFailure = null
    if (pages.length >= Number(options.minCandidates)) {
      distillBusy = true
      try {
        const result = await distillPages(pages, options, now, null)
        if (result.ok || result.code === 'cancelled' || lifetime.signal.aborted) return result
        modelFailure = result
      } finally {
        distillBusy = false
      }
    }

    const state = refresh().state
    const memoryOptions = { ...(cfg.memory ?? {}), scope: goal.scope }
    if (goal.workspace) memoryOptions.workspace = goal.workspace
    const group = foldCandidates(state, now, memoryOptions)[0]
    if (group) {
      const picked = group.paths.slice(0, 4).map((path) => state.pages?.[path]).filter(Boolean)
      const lines = defragLines(picked)
      if (lines.length >= 2) {
        const draft = buildFoldDraft(state, picked, lines, now, options)
        record({ ...draft, why: 'manual-scope' })
        log.info?.(`[personality] 手动合并 ${picked.length} 条到 ${draft.into}`)
        return {
          ok: true,
          code: 'done',
          mode: 'defrag',
          message: `把 ${picked.length} 条旧记忆并进了「${draft.title}」`,
          pages: picked.length,
          into: draft.into,
        }
      }
    }
    return modelFailure ?? { ok: false, code: 'empty', message: '这个范围暂时没有够旧、够弱的记忆可以整理' }
  }

  /** 回合结束时调：三件事各自容错，一件失败不拖累另一件 */
  function onTurnEnd(agent) {
    if (lifetime.signal.aborted) return
    if (agent) lastAgent = agent
    try {
      autoUnfoldLegacy()
    } catch (error) {
      log.warn?.(`[personality] 自动拆回旧摘要失败：${error.message}`)
    }
    try {
      autoArchiveWorklogFolds()
    } catch (error) {
      log.warn?.(`[personality] 自动归档工作记录摘要失败：${error.message}`)
    }
    cancelIdle()
    try {
      armBasisCheck()
    } catch (error) {
      log.warn?.(`[personality] 安排依据核对失败：${error.message}`)
    }
    // 整理页占比超预算时先合并整理页，自动腾位和自动巩固都让路。
    let compacted = 0
    try {
      compacted = autoCompactFolds()
    } catch (error) {
      log.warn?.(`[personality] 整理页再合并失败：${error.message}`)
    }
    if (compacted > 0 || distillBusy) return
    // 有足量待巩固的页时，确定性合并不得提前消耗同一批候选。
    let scheduled = false
    try {
      scheduled = armDistill()
    } catch (error) {
      log.warn?.(`[personality] 安排自动巩固失败：${error.message}`)
    }
    if (!scheduled) {
      try {
        autoDefragIndex()
      } catch (error) {
        log.warn?.(`[personality] 安排自动巩固失败：${error.message}`)
      }
    }
  }

  /** 插件卸载时清计时器（原来卸载后计时器还会触发） */
  function dispose() {
    lifetime.abort()
    cancelIdle()
    if (basisTimer) clearTimeout(basisTimer)
    distillTimer = basisTimer = null
  }

  return {
    onTurnEnd, armDistill, armBasisCheck, autoDefragIndex, runDistill, organizeScope, runBasisCheck,
    maintenanceDue, status, cancelIdle,
    autoCompactFolds, autoArchiveWorklogFolds, autoUnfoldLegacy, dispose,
  }
}

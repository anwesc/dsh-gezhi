/**
 * 自动巩固：回合结束、安静一阵之后做三件事。
 * - basis：巡带依据的记忆，文件/符号没了或变了就让模型复核
 * - distill：把冷下来的旧记忆压成一条摘要（每日限次，次数落盘）
 * - defrag：索引排队时的确定性合并，不调模型
 *
 * 只通过 record() 写事件；模型不可用就安静退出，绝不写半条。
 */
import { BASIS, buildReviewPrompt, checkBasis, parseReview, pickChecks } from '../basis.js'
import { DISTILL, buildDistillPrompt, buildFoldDraft, canRun, nextCounter, parseDistill, pickCandidates } from '../distill.js'
import {
  FOLD_BUDGET, foldBudgetExceeded, foldMergeLines, pickExpiredWorklogFolds, pickFoldMerge,
} from '../foldBudget.js'
import { foldCandidates, isVisible, memoryIndex, strengthOf, truncate } from '../memory.js'
import { readJson, writeJsonAtomic } from '../store.js'
import { layoutPaths } from '../layout.js'
import { pageScope, parseTargetScope, scopeKeyOf } from '../scope.js'
import { unfoldCandidates } from '../unfold.js'
import { backgroundModelSlotOf } from './modelSlot.js'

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
export async function completeWithMeta(target, { system, user, maxTokens, temperature, purpose }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS)
  try {
    let text = ''
    let reasoningChars = 0
    let finish = null
    let failure = null
    const chunkTypes = {}
    const prepared = await prepareTargetCall(target, { maxTokens, temperature, signal: controller.signal })
    for await (const chunk of prepared.stream({
      ...prepared.config,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
      signal: controller.signal,
      purpose,
    })) {
      const type = chunk?.type ?? 'unknown'
      chunkTypes[type] = (chunkTypes[type] ?? 0) + 1
      if (type === 'text-delta') text += chunk.text ?? ''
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
    return { text, reasoningChars, finish, chunkTypes }
  } finally {
    clearTimeout(timer)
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
export function createConsolidation(ctx, { cfg, dataDir, refresh, record, log }) {
  const distillFile = layoutPaths(dataDir).distill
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
   * 同一回合内循环合并，直到占比降回阈值内或没有可合并的同范围组。
   */
  function autoCompactFolds() {
    const now = Date.now()
    let rounds = 0
    for (let round = 0; round < FOLD_BUDGET.maxRoundsPerRun; round += 1) {
      const state = refresh().state
      if (!foldBudgetExceeded(state)) break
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
    const options = { ...BASIS, ...(cfg.basis ?? {}) }
    if (options.enabled === false) return
    const minutes = Number(options.checkMinutes)
    if (!(minutes > 0)) return
    if (basisTimer) clearTimeout(basisTimer)
    basisTimer = setTimeout(() => {
      basisTimer = null
      void runBasisCheck()
    }, minutes * 60 * 1000)
    basisTimer.unref?.()
  }

  /**
   * 巡一遍带依据的记忆：文件在不在、符号还在不在、文件动没动过。
   * 只写「状态变了」的事件，不写流水；missing 只标记不判死（可能只是换了台机器）。
   */
  async function runBasisCheck() {
    if (basisBusy) return
    const options = { ...BASIS, ...(cfg.basis ?? {}) }
    if (options.enabled === false) return
    basisBusy = true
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
      if (!dirty.length) return
      const target = pickModel(ctx, lastAgent)
      if (!target) return
      for (const { page, checked } of dirty.slice(0, Math.max(1, Number(options.maxReviews) || 1))) {
        try {
          const { system, user } = buildReviewPrompt(page, checked, options)
          const text = await complete(target, { system, user, maxTokens: 200, temperature: 0, purpose: 'personality-basis' })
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
          log.info?.(`[personality] 核对依据：${page.path} → ${verdict.decision}`)
        } catch (error) {
          log.warn?.(`[personality] 复核依据失败（没改任何东西）：${error.message}`)
        }
      }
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
      const key = `${scopeKeyOf(pageScope(page, state.pages))}\u0000${tag}`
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

  function armDistill() {
    if (cfg.distill?.enabled === false) return
    const minutes = Number(cfg.distill?.idleMinutes ?? DISTILL.idleMinutes)
    if (!(minutes > 0)) return
    if (distillTimer) clearTimeout(distillTimer)
    distillTimer = setTimeout(() => {
      distillTimer = null
      void runDistill()
    }, minutes * 60 * 1000)
    distillTimer.unref?.()
  }

  /**
   * 把一批候选交给宿主模型压成摘要；调用方负责置 distillBusy。
   * counter 传 null 表示手动整理，不占自动巩固的每日次数。
   */
  async function distillPages(pages, options, now, counter) {
    const target = pickModel(ctx, lastAgent)
    if (!target) {
      return { ok: false, code: 'no-model', message: '没有可用的模型，当前无法生成摘要' }
    }
    try {
      const { system, user } = buildDistillPrompt(pages, options)
      const text = await complete(target, { system, user, maxTokens: 600, temperature: 0.3, purpose: 'personality-distill' })
      const lines = parseDistill(text, options)
      if (lines.length < 2) {
        return { ok: false, code: 'failed', message: '模型没有给出可用的摘要，什么也没改' }
      }
      const draft = buildFoldDraft(refresh().state, pages, lines, now, options)
      record(draft)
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
      log.warn?.(`[personality] 自动巩固失败（没写任何东西）：${error.message}`)
      return { ok: false, code: 'failed', message: `整理失败：${error.message}` }
    }
  }

  /** 用宿主默认模型压一次；模型不可用就安静退出，绝不写半条 */
  async function runDistill() {
    if (distillBusy) return
    const options = { ...DISTILL, ...(cfg.distill ?? {}) }
    if (options.enabled === false) return
    const counter = readJson(distillFile, {})
    const now = Date.now()
    if (!canRun(counter, now, options).ok) return
    const state = refresh().state
    if (foldBudgetExceeded(state)) return
    let pages = []
    try {
      pages = pickCandidates(state, now, options)
    } catch (error) {
      log.warn?.(`[personality] 巩固挑选失败：${error.message}`)
      return
    }
    if (pages.length < Number(options.minCandidates)) return
    if (!pickModel(ctx, lastAgent)) {
      log.warn?.('[personality] 没有可用的模型，自动巩固跳过')
      return
    }
    distillBusy = true
    try {
      return await distillPages(pages, options, now, counter)
    } finally {
      distillBusy = false
    }
  }

  /**
   * 全局索引被字数预算挤出队列时，用模型把全局候选蒸馏一轮。
   * 只处理 scope=global 的页，不动任何工作区；自动开关和每日次数照常生效。
   */
  function armGlobalDistill() {
    if (cfg.distill?.enabled === false || distillBusy) return false
    const now = Date.now()
    const options = { ...DISTILL, ...(cfg.distill ?? {}) }
    let state
    try {
      state = refresh().state
    } catch (error) {
      log.warn?.(`[personality] 全局巩固刷新失败：${error.message}`)
      return false
    }
    if (foldBudgetExceeded(state)) return false
    const index = memoryIndex(state, now, '', { ...(cfg.memory ?? {}), scope: 'global' })
    if (index.candidates <= index.selected.length) return false
    const counter = readJson(distillFile, {})
    if (!canRun(counter, now, options).ok) return false
    let pages = []
    try {
      pages = pickCandidates(state, now, { ...options, scope: 'global' })
    } catch (error) {
      log.warn?.(`[personality] 全局巩固挑选失败：${error.message}`)
      return false
    }
    if (pages.length < Number(options.minCandidates)) return false
    if (!pickModel(ctx, lastAgent)) {
      log.warn?.('[personality] 没有可用的模型，全局自动巩固跳过')
      return false
    }
    distillBusy = true
    void distillPages(pages, options, now, counter)
      .catch((error) => log.warn?.(`[personality] 全局自动巩固失败：${error.message}`))
      .finally(() => { distillBusy = false })
    return true
  }

  /**
   * 设置页「整理这个范围」：只动一个全局或工作区，不碰别的范围。
   * 候选够多就先用模型蒸馏（手动不受自动开关/每日次数限制）；
   * 不够或没有模型时退回确定性同标签合并；都没有就如实说没有可整理的。
   */
  async function organizeScope(target) {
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
        if (result.ok) return result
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
    for (const step of [armDistill, armBasisCheck]) {
      try {
        step()
      } catch (error) {
        log.warn?.(`[personality] 安排自动巩固失败：${error.message}`)
      }
    }
    // 整理页占比超预算时先合并整理页，自动腾位和自动巩固都让路。
    let compacted = 0
    try {
      compacted = autoCompactFolds()
    } catch (error) {
      log.warn?.(`[personality] 整理页再合并失败：${error.message}`)
    }
    if (compacted > 0) return
    // 全局索引排队时先让模型挑一轮；它跑着的时候不能再让确定性合并动同一批页。
    let globalStarted = false
    try {
      globalStarted = Boolean(armGlobalDistill())
    } catch (error) {
      log.warn?.(`[personality] 安排自动巩固失败：${error.message}`)
    }
    if (!globalStarted) {
      try {
        autoDefragIndex()
      } catch (error) {
        log.warn?.(`[personality] 安排自动巩固失败：${error.message}`)
      }
    }
  }

  /** 插件卸载时清计时器（原来卸载后计时器还会触发） */
  function dispose() {
    if (distillTimer) clearTimeout(distillTimer)
    if (basisTimer) clearTimeout(basisTimer)
    distillTimer = basisTimer = null
  }

  return {
    onTurnEnd, armDistill, armBasisCheck, autoDefragIndex, runDistill, organizeScope, runBasisCheck,
    autoCompactFolds, autoArchiveWorklogFolds, autoUnfoldLegacy, dispose,
  }
}

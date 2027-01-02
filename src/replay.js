/**
 * 重放：事件流 → 当前状态。
 *
 * 状态里的每个数值都必须能由「事件 + 时间」重算出来；state.json 只是缓存，
 * 删掉它、从 git 拉一份 journal，能重放出同样的结果——这是"真源只有一个"的检验方式。
 *
 * 重放不读 now：心情的衰减在渲染时按当前时间算，所以同一份 journal 永远折叠出同一份状态。
 */
import { applySignal, baseline, MOOD_DEFAULTS } from './mood.js'
import { clamp01, defaultTraits, growthResistance, crossedSteps, isAxis } from './traits.js'
import { BOND, BOND_ACTIONS, MEND, MEND_LABELS, bondOffset, clampHeat, defaultBond } from './bond.js'
import { isVisible, normalizeLinks, normalizeTags } from './memory.js'
import { OBSERVATION, normalizeObservationKey } from './observations.js'
import { mergeWorklog, worklogLimits } from './worklog.js'
import { pageScope, eventScope, parseTargetScope, scopeKeyOf } from './scope.js'

export const STATE_VERSION = 2

export function normalizeRename(value) {
  // 先检查原文，避免 trim 吞掉首尾的换行或控制字符。
  if (typeof value !== 'string' || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) return null
  const name = value.trim()
  return name && [...name].length <= 32 ? name : null
}

export function emptyState() {
  const traits = defaultTraits()
  return {
    version: STATE_VERSION,
    phase: 'seed',
    profile: { name: null, gender: null, userCall: null, createdAt: null, seededAt: null },
    traits,
    mood: { ...MOOD_DEFAULTS, ...baseline(traits) },
    bond: defaultBond(null),
    shifts: [],
    pages: {},
    /** 用户自选的索引：scopeKey → { paths, at }；空/不存在 = 该范围照常自动挑 */
    indexOverrides: {},
    observations: {},
    episodes: {},
    milestones: [],
    stats: {
      events: 0,
      userTurns: 0,
      firstEventAt: null,
      lastEventAt: null,
      seededAt: null,
      devices: [],
    },
    intimacy: 0.15,
  }
}

/** 亲密度：聊得越多、相处越久越高（0.15 起步，0.9 封顶），影响心情幅度也影响语气 */
export function intimacyOf(state) {
  const turns = state.stats?.userTurns ?? 0
  const seeded = state.stats?.seededAt ? Date.parse(state.stats.seededAt) : null
  const last = state.stats?.lastEventAt ? Date.parse(state.stats.lastEventAt) : null
  const days = seeded && last ? Math.max(0, (last - seeded) / 86400000) : 0
  const byTurns = 1 - Math.exp(-turns / 60)
  const byDays = 1 - Math.exp(-days / 14)
  return Math.min(0.95, clamp01(0.15 + 0.45 * byTurns + 0.2 * byDays + bondOffset(state.bond)))
}

function touch(state, event) {
  const stats = state.stats
  stats.events += 1
  if (!stats.firstEventAt) stats.firstEventAt = event.at
  const at = Date.parse(event.at)
  if (!stats.lastEventAt || at >= Date.parse(stats.lastEventAt)) stats.lastEventAt = event.at
  const device = typeof event.id === 'string' ? event.id.split('-')[0] : null
  if (device && !stats.devices.includes(device)) stats.devices.push(device)
}

/**
 * 单条事件。不认识/不合法的返回 false，由 fold 计入 diagnostics。
 * 注意：这里**不做**成长合法性判断（那是写入时的护栏），只做"能不能应用"。
 */
export function applyEvent(state, event, opts = {}) {
  if (!event || typeof event.kind !== 'string') return false
  const atMs = Date.parse(event.at)
  if (Number.isNaN(atMs)) return false

  switch (event.kind) {
    case 'seed': {
      const name = typeof event.name === 'string' ? event.name.trim() : ''
      if (!name) return false
      state.profile.name = name
      state.profile.gender = event.gender ?? null
      state.profile.userCall = event.userCall ?? null
      state.profile.seededAt = event.at
      state.profile.createdAt = state.profile.createdAt ?? event.at
      state.phase = 'active'
      state.stats.seededAt = event.at
      if (!state.bond?.since) state.bond = defaultBond(event.at)
      break
    }
    case 'rename': {
      const name = normalizeRename(event.name)
      if (state.phase !== 'active' || !name) return false
      state.profile.name = name
      break
    }
    case 'observation': {
      const key = normalizeObservationKey(event.key)
      const value = typeof event.value === 'string' ? event.value.trim() : ''
      if (!key || !value || value.length > OBSERVATION.maxValueChars) return false
      if (!state.observations) state.observations = {}
      const prev = state.observations[key]
      // 同一个 key 只保留「当前值」；被替换的旧值进 history（最多 5 条），
      // 这样「我不喜欢太长」不会和「我不喜欢长回复」并排堆成两条。
      const history = prev && prev.value === value
        ? (prev.history ?? [])
        : prev
          ? [...(prev.history ?? []), { value: prev.value, at: prev.updatedAt }].slice(-5)
          : []
      state.observations[key] = {
        key,
        value,
        confidence: Number.isFinite(event.confidence) ? clamp01(event.confidence) : 0.6,
        evidence: typeof event.evidence === 'string' ? event.evidence.trim().slice(0, 200) : null,
        at: prev?.at ?? event.at,
        updatedAt: event.at,
        count: (prev?.count ?? 0) + 1,
        why: event.why ?? prev?.why ?? null,
        history,
      }
      break
    }
    case 'observation-drop': {
      const key = normalizeObservationKey(event.key)
      if (!key || !state.observations?.[key]) return false
      delete state.observations[key]
      break
    }
    case 'observation-clear': {
      if (!state.observations || Object.keys(state.observations).length === 0) return false
      state.observations = {}
      break
    }
    case 'affect': {
      const signal = event.signal
      if (!signal || ![signal.v, signal.e, signal.t].every((x) => Number.isFinite(x))) return false
      state.mood = applySignal(state.mood, state.traits, signal, state.intimacy, atMs, opts)
      if (event.role !== 'assistant') state.stats.userTurns += 1
      break
    }
    case 'growth': {
      if (!isAxis(event.axis) || !Number.isFinite(event.delta)) return false
      const slot = state.traits[event.axis]
      const before = slot.v
      const next = clamp01(before + event.delta * growthResistance(slot.n))
      slot.v = next
      slot.n += 1
      for (const step of crossedSteps(before, next)) {
        state.milestones.push({ at: event.at, kind: 'growth', axis: event.axis, step, gist: event.gist ?? null })
      }
      break
    }
    case 'shift': {
      if (!isAxis(event.axis) || !Number.isFinite(event.delta)) return false
      const slot = state.traits[event.axis]
      const before = slot.v
      const next = clamp01(before + event.delta)
      slot.v = next
      state.shifts.push({
        at: event.at,
        axis: event.axis,
        delta: event.delta,
        gist: event.gist ?? null,
        why: event.why ?? null,
      })
      for (const step of crossedSteps(before, next)) {
        state.milestones.push({ at: event.at, kind: 'shift', axis: event.axis, step, gist: event.gist ?? null })
      }
      break
    }
    case 'bond': {
      const action = event.action
      if (!BOND_ACTIONS.includes(action)) return false
      const bond = state.bond ?? (state.bond = defaultBond(state.stats.seededAt))
      if (action === 'up') {
        if (bond.level >= BOND.maxLevel) return false
        bond.level += 1
        bond.since = event.at
        bond.turnsAt = state.stats.userTurns
      } else if (action === 'down') {
        bond.level = Math.max(0, bond.level - 1)
        bond.rift = { at: event.at, why: event.why ?? null, gist: event.gist ?? null, heat: MEND.downHeat }
        bond.since = event.at
        bond.turnsAt = state.stats.userTurns
      } else if (action === 'rift') {
        if (bond.rift) return false
        bond.rift = { at: event.at, why: event.why ?? null, gist: event.gist ?? null, heat: MEND.riftHeat }
      } else if (action === 'mend') {
        if (!bond.rift) return false
        const delta = Number(event.delta)
        if (!Number.isFinite(delta) || delta <= 0) return false
        const heat = clampHeat((bond.rift.heat ?? MEND.riftHeat) - delta)
        if (heat <= MEND.clearBelow) {
          bond.rift = null
          state.milestones.push({ at: event.at, kind: 'bond', label: 'mend', gist: MEND_LABELS[event.why] ?? '疙瘩解开了' })
        } else {
          bond.rift.heat = heat
        }
      } else if (action === 'repair') {
        if (!bond.rift) return false
        bond.rift = null
      }
      if (action !== 'mend') {
        state.milestones.push({
          at: event.at,
          kind: 'bond',
          label: `${event.action}`,
          gist: event.gist ?? event.why ?? null,
        })
      }
      break
    }
    case 'page':
    case 'worklog-append': {
      if (typeof event.path !== 'string' || !event.path) return false
      const prev = state.pages[event.path] ?? {}
      // 显式 scope 优先（同 path 重写可以移动范围）；没带就沿用旧页的显式范围；
      // 旧页一直没带过 scope → 不写这两个字段，读取时按 legacy 路径/来源推。
      const explicit = eventScope(event)
      const nextScope = explicit ?? (prev.scope ? { scope: prev.scope, workspace: prev.workspace ?? null } : null)
      let content
      if (event.kind === 'worklog-append') {
        if (typeof event.append !== 'string' || !event.append) return false
        // 旧 page 事件是整页快照；新 worklog-append 只带本轮增量，在这里按顺序叠加。
        content = mergeWorklog(
          typeof prev.content === 'string' ? prev.content : '',
          event.append,
          worklogLimits(event.limits),
          event.worklogVersion,
        )
      } else {
        content = typeof event.content === 'string' ? event.content : (prev.content ?? '')
      }
      const title =
        typeof event.title === 'string' && event.title.trim() ? event.title.trim() : (prev.title ?? event.path)
      state.pages[event.path] = {
        ...prev,
        path: event.path,
        title,
        content,
        gist: typeof event.gist === 'string' ? event.gist : (prev.gist ?? null),
        tags: Array.isArray(event.tags)
          ? normalizeTags(event.tags)
          : (prev.tags ?? []),
        salience: [1, 2, 3].includes(event.salience) ? event.salience : (prev.salience ?? 2),
        source: typeof event.source === 'string' ? event.source : (prev.source ?? 'tool'),
        pinned: event.pinned === undefined ? Boolean(prev.pinned) : Boolean(event.pinned),
        at: prev.at ?? event.at,
        updatedAt: event.at,
        recallCount: prev.recallCount ?? 0,
        lastRecallAt: prev.lastRecallAt ?? null,
        lastRecallVia: prev.lastRecallVia ?? null,
        supersededBy: prev.supersededBy ?? null,
        invalidAt: null,
        invalidatedBy: null,
        basis: event.basis === undefined ? (prev.basis ?? null) : (event.basis?.path ? event.basis : null),
        basisState: null,
        basisCheckedAt: null,
        invalidWhy: null,
        sources: prev.sources ?? [],
        kind: prev.kind ?? 'page',
        subject: event.subject === undefined ? (prev.subject ?? 'self') : event.subject === 'user' ? 'user' : 'self',
        links: event.links === undefined ? (prev.links ?? []) : normalizeLinks(event.links),
        forgottenAt: null,
        forgottenWhy: null,
        ...(nextScope
          ? { scope: nextScope.scope, workspace: nextScope.scope === 'workspace' ? nextScope.workspace : null }
          : {}),
      }
      break
    }
    case 'basis-check': {
      if (typeof event.path !== 'string' || !event.path) return false
      const page = state.pages[event.path]
      if (!page || page.forgottenAt) return false
      if (event.basis?.path) page.basis = event.basis
      page.basisState = typeof event.state === 'string' ? event.state : null
      page.basisCheckedAt = event.at
      break
    }
    case 'invalidate': {
      if (typeof event.path !== 'string' || !event.path) return false
      const page = state.pages[event.path]
      if (!page || page.forgottenAt) return false
      page.invalidAt = event.at
      page.invalidatedBy = typeof event.invalidatedBy === 'string' && event.invalidatedBy ? event.invalidatedBy : null
      page.invalidWhy = typeof event.why === 'string' ? event.why.slice(0, 200) : null
      break
    }
    case 'recall': {
      const page = typeof event.path === 'string' ? state.pages[event.path] : null
      if (!page || page.forgottenAt) return false
      page.recallCount = (page.recallCount ?? 0) + 1
      page.lastRecallAt = event.at
      page.lastRecallVia = event.via === 'tool' ? 'tool' : 'inject'
      break
    }
    case 'fold': {
      const into = typeof event.into === 'string' ? event.into : ''
      const from = Array.isArray(event.from) ? event.from.filter((path) => typeof path === 'string' && path) : []
      if (!into || !from.length) return false
      const present = from.map((path) => state.pages[path]).filter((page) => page && !page.forgottenAt && page.path !== into)
      if (!present.length) return false
      const subjects = new Set(present.map((page) => (page.subject === 'user' ? 'user' : 'self')))
      if (subjects.size > 1) return false
      const subject = subjects.has('user') ? 'user' : 'self'
      const prev = state.pages[into] ?? {}
      if (prev.path && (prev.subject === 'user' ? 'user' : 'self') !== subject) return false
      const sources = []
      const inherited = []
      for (const path of from) {
        const page = state.pages[path]
        if (!page || page.forgottenAt || path === into) continue
        inherited.push(...(page.links ?? []))
        page.supersededBy = into
        sources.push(path)
      }
      if (!sources.length) return false
      const merged = [...new Set([...(prev.sources ?? []), ...sources])]
      const links = normalizeLinks([...(prev.links ?? []), ...inherited]).filter(
        (link) => link !== into && isVisible(state.pages[link]),
      )
      // 折叠页继承来源的范围：显式事件 > 所有来源一致的范围 > 全局。
      let nextScope = eventScope(event)
      if (!nextScope) {
        const scopes = new Map()
        for (const path of sources) {
          const info = pageScope(state.pages[path], state.pages)
          scopes.set(info.scope === 'workspace' ? `workspace:${info.workspace}` : 'global', info)
        }
        nextScope = scopes.size === 1 ? [...scopes.values()][0] : { scope: 'global', workspace: null }
      }
      state.pages[into] = {
        ...prev,
        path: into,
        title: typeof event.title === 'string' && event.title.trim() ? event.title.trim() : (prev.title ?? into),
        content:
          typeof event.content === 'string'
            ? event.content
            : (prev.content ?? merged.map((path) => `- ${path}`).join('\n')),
        gist: typeof event.gist === 'string' ? event.gist : (prev.gist ?? null),
        tags: event.tags ? normalizeTags(event.tags) : (prev.tags ?? []),
        salience: [1, 2, 3].includes(event.salience) ? event.salience : (prev.salience ?? 2),
        source: event.source === 'rule' ? 'rule' : 'digest',
        pinned: Boolean(prev.pinned),
        at: prev.at ?? event.at,
        updatedAt: event.at,
        recallCount: prev.recallCount ?? 0,
        lastRecallAt: prev.lastRecallAt ?? null,
        lastRecallVia: prev.lastRecallVia ?? null,
        supersededBy: prev.supersededBy ?? null,
        forgottenAt: null,
        forgottenWhy: null,
        kind: 'fold',
        subject,
        sources: merged,
        links,
        scope: nextScope.scope,
        workspace: nextScope.scope === 'workspace' ? nextScope.workspace : null,
      }
      break
    }
    case 'unfold': {
      // 把一条折叠摘要拆回它的来源：来源不再被它压着，摘要自己软删。
      // 只解除仍然指向这条摘要的来源；后来又被折进别处的来源不动。
      const path = typeof event.path === 'string' ? event.path : ''
      const page = path ? state.pages[path] : null
      if (!page || page.kind !== 'fold' || page.forgottenAt) return false
      const restored = []
      for (const sourcePath of page.sources ?? []) {
        const source = state.pages[sourcePath]
        if (!source || source.forgottenAt || source.supersededBy !== path) continue
        source.supersededBy = null
        restored.push(sourcePath)
      }
      if (!restored.length) return false
      page.forgottenAt = event.at
      page.forgottenWhy = typeof event.why === 'string' && event.why ? event.why.slice(0, 200) : '拆回来源'
      break
    }
    case 'forget': {
      const page = typeof event.path === 'string' ? state.pages[event.path] : null
      if (!page || page.forgottenAt) return false
      page.forgottenAt = event.at
      page.forgottenWhy = typeof event.why === 'string' ? event.why : null
      break
    }
    case 'forget-scope': {
      // 删掉某个范围当前的全部记忆（软删，事件可重放）；以后新记的还会出现。
      const target = parseTargetScope(event.scope, event.workspace)
      if (!target) return false
      const why = typeof event.why === 'string' && event.why ? event.why.slice(0, 200) : '删除这个范围'
      for (const page of Object.values(state.pages ?? {})) {
        if (page.forgottenAt) continue
        if (scopeKeyOf(pageScope(page, state.pages)) !== target.key) continue
        page.forgottenAt = event.at
        page.forgottenWhy = why
      }
      if (state.indexOverrides) delete state.indexOverrides[target.key]
      break
    }
    case 'index-set': {
      // 用户自选某个范围的索引：路径非空 = 保存自选；
      // manual:true 时路径为空也保存成自选（清空索引，记忆还在）；否则空数组 = 恢复自动挑选。
      const target = parseTargetScope(event.scope, event.workspace)
      if (!target || !Array.isArray(event.paths)) return false
      const overrides = state.indexOverrides ?? (state.indexOverrides = {})
      const paths = []
      for (const raw of event.paths) {
        if (typeof raw !== 'string' || !raw || paths.includes(raw)) continue
        paths.push(raw)
        if (paths.length >= 24) break
      }
      if (event.paths.length && !paths.length) return false
      if (paths.length || event.manual === true) overrides[target.key] = { paths, at: event.at }
      else delete overrides[target.key]
      break
    }
    case 'pin': {
      if (!isAxis(event.axis)) return false
      if (!state.traits[event.axis]) return false
      state.traits[event.axis].pinned = Boolean(event.pinned)
      break
    }
    case 'reset': {
      const scope = event.scope === 'all' ? 'all' : event.scope
      if (scope === 'mood') {
        state.mood = { ...baseline(state.traits), at: atMs, mode: 'focused' }
      } else if (scope === 'traits') {
        state.traits = defaultTraits()
        state.mood = { ...baseline(state.traits), at: atMs, mode: 'focused' }
      } else if (scope === 'all') {
        state.traits = defaultTraits()
        state.mood = { ...baseline(state.traits), at: atMs, mode: 'focused' }
        state.pages = {}
        state.indexOverrides = {}
        state.observations = {}
        state.episodes = {}
        state.milestones = []
        state.bond = defaultBond(null)
        state.shifts = []
        state.stats.userTurns = 0
        state.stats.seededAt = null
        state.stats.firstEventAt = null
        state.stats.lastEventAt = null
        state.profile.name = null
        state.profile.gender = null
        state.profile.userCall = null
        state.phase = 'seed'
        state.stats.seededAt = null
        state.profile.seededAt = null
      } else {
        return false
      }
      break
    }
    case 'episode': {
      // 情节是对话的归纳层：只存摘要和消息 id，全文仍留在 message 事件里。
      const id =
        typeof event.episodeId === 'string'
          ? event.episodeId.trim()
          : typeof event.id === 'string'
            ? event.id.trim()
            : ''
      const startAt = typeof event.startAt === 'string' ? event.startAt.trim() : ''
      if (!id || !startAt || Number.isNaN(Date.parse(startAt))) return false
      const prev = state.episodes[id] ?? {}
      const num = (value, fallback) => (Number.isFinite(value) ? value : fallback)
      const moodOf = (value) =>
        value && typeof value === 'object'
          ? { v: num(value.v, 0), e: num(value.e, 0), t: num(value.t, 0) }
          : (prev.mood ?? null)
      state.episodes[id] = {
        ...prev,
        id,
        session: typeof event.session === 'string' ? event.session : (prev.session ?? null),
        startAt,
        project: typeof event.project === 'string' ? event.project : null,
        endAt:
          typeof event.endAt === 'string' && !Number.isNaN(Date.parse(event.endAt))
            ? event.endAt
            : (prev.endAt ?? startAt),
        messageIds: Array.isArray(event.messageIds)
          ? event.messageIds.map(String).filter(Boolean).slice(0, 200)
          : (prev.messageIds ?? []),
        turns: num(event.turns, prev.turns ?? 0),
        title: typeof event.title === 'string' ? event.title : (prev.title ?? ''),
        gist: typeof event.gist === 'string' ? event.gist : (prev.gist ?? ''),
        terms: Array.isArray(event.terms) ? event.terms.map(String).filter(Boolean).slice(0, 12) : (prev.terms ?? []),
        mood: moodOf(event.mood),
      }
      break
    }
    case 'message': {
      // 全量对话只给索引读，不进 state：state.json 不该为聊天记录膨胀。
      const text = typeof event.text === 'string' ? event.text.trim() : ''
      if (!text) return false
      break
    }
    case 'milestone': {
      state.milestones.push({ at: event.at, kind: event.kind, gist: event.gist ?? null, label: event.label ?? null })
      break
    }
    default:
      return false
  }

  touch(state, event)
  state.intimacy = intimacyOf(state)
  return true
}

/**
 * 全量重放。
 * @returns {{state:object, diagnostics:{applied:number, skipped:number, skippedKinds:Record<string,number>}}}
 */
export function fold(events = [], opts = {}) {
  const state = emptyState()
  const diagnostics = { applied: 0, skipped: 0, skippedKinds: {} }
  for (const event of events) {
    if (applyEvent(state, event, opts)) {
      diagnostics.applied += 1
    } else {
      diagnostics.skipped += 1
      const kind = event?.kind ?? '(none)'
      diagnostics.skippedKinds[kind] = (diagnostics.skippedKinds[kind] ?? 0) + 1
    }
  }
  state.intimacy = intimacyOf(state)
  return { state, diagnostics }
}

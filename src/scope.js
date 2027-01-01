/**
 * 记忆范围：全局（global）与工作区（workspace）。
 *
 * 新写入的 page / fold 事件带显式 scope + workspace（工作区 id 来自 projectId）；
 * 旧事件没有这两个字段，读取时按路径/来源推一个 legacy 范围：
 *   projects/<名>/…、worklog/<日期>/<名>  → 工作区（key = `legacy:<名>`）
 *   摘要页跟着来源走；认不出或混了 → 全局
 * 这样旧 journal 不用迁移也能继续按原来的上下文注入。
 *
 * 这个文件是纯函数：不读文件、不写事件。
 */

import { worklogSlug } from './worklog.js'

export const GLOBAL = 'global'
export const WORKSPACE = 'workspace'
export const LEGACY_PREFIX = 'legacy:'

/** 工作区 id 只接受短字符串（hex 或 legacy:<slug>）；非法一律当没有 */
export function normalizeWorkspace(value) {
  const id = String(value ?? '').trim().toLowerCase()
  return /^[a-z0-9][a-z0-9:_-]{0,79}$/.test(id) ? id : null
}

/**
 * 把「整理某个范围」的请求（scope + workspace）收敛成稳定的目标；不认识返回 null。
 * key 和 pageScope/scopeKeyOf 的字符串保持一致：global 或 workspace:<id>。
 */
export function parseTargetScope(scope, workspace) {
  if (scope === GLOBAL) return { scope: GLOBAL, workspace: null, key: GLOBAL }
  if (scope !== WORKSPACE) return null
  const id = normalizeWorkspace(workspace)
  if (!id) return null
  return { scope: WORKSPACE, workspace: id, key: `${WORKSPACE}:${id}` }
}

/** 旧的 worklog 名：和 worklogSlug 一致（小写，非字母数字变 -，空则 workspace） */
export function legacySlug(text) {
  return worklogSlug(text)
}

/**
 * 当前这轮的「工作区身份」集合：新的工作区 id，加上按 cwd 各段推出来的旧名。
 * 旧项目页 / 旧工作记录只认旧名；新页只认新 id。两者都能被同一个 cwd 命中。
 */
export function workspaceKeys(workspace, cwd) {
  const keys = new Set()
  const id = normalizeWorkspace(workspace)
  if (id) keys.add(id)
  for (const segment of String(cwd ?? '').toLowerCase().split(/[\\/]+/).filter(Boolean)) {
    keys.add(`${LEGACY_PREFIX}${segment}`)
    keys.add(`${LEGACY_PREFIX}${legacySlug(segment)}`)
  }
  return keys
}

/** 旧页按路径/来源归属的工作区名（不带 legacy: 前缀）；认不出返回 null */
export function legacyWorkspaceOf(page, pages = {}, seen = new Set()) {
  if (!page || seen.has(page.path)) return null
  seen.add(page.path)
  const path = String(page.path ?? '')
  const project = /^projects\/([^/]+)/i.exec(path)?.[1]
  if (project) return project.toLowerCase()
  const worklog = /^worklog\/\d{4}-\d{2}-\d{2}\/([^/]+)$/i.exec(path)?.[1]
  if (worklog) return worklog.toLowerCase()
  const sources = page.sources ?? []
  if (!sources.length) return null
  const found = new Set()
  for (const source of sources) {
    // 每个来源各走自己的递归栈（防环），来源里有认不出的/全局的 → 整页算全局
    const name = legacyWorkspaceOf(pages[source] ?? { path: source }, pages, new Set(seen))
    if (!name) return null
    found.add(name)
  }
  return found.size === 1 ? [...found][0] : null
}

/** 一页的生效范围：显式字段优先，旧页走 legacy 推导 */
export function pageScope(page, pages = {}) {
  if (page?.scope === GLOBAL) return { scope: GLOBAL, workspace: null }
  if (page?.scope === WORKSPACE) {
    const workspace = normalizeWorkspace(page.workspace)
    return workspace ? { scope: WORKSPACE, workspace } : { scope: GLOBAL, workspace: null }
  }
  const legacy = legacyWorkspaceOf(page, pages, new Set())
  if (legacy) return { scope: WORKSPACE, workspace: `${LEGACY_PREFIX}${legacy}`, legacy: true }
  return { scope: GLOBAL, workspace: null }
}

/** pageScope() 结果的稳定分组键：global 或 workspace:<id> */
export function scopeKeyOf(info) {
  return info.scope === GLOBAL ? GLOBAL : `${WORKSPACE}:${info.workspace}`
}

/** 稳定分组键：global 或 workspace:<id>（fold 候选、摘要、统计都要按它分桶） */
export function scopeKey(page, pages = {}) {
  return scopeKeyOf(pageScope(page, pages))
}

/**
 * 召回/索引过滤：返回 null 表示不过滤（没有工作区上下文的纯函数调用，保持旧行为）。
 * mode: 'auto' 默认 = 全局 + 当前工作区；'global' 只看全局；'workspace' 只看工作区；'all' 全看。
 */
export function allowedScopes(options = {}) {
  const mode = options.scope ?? 'auto'
  if (mode === 'all') return null
  if (mode === 'global') return { global: true, workspaces: new Set() }
  const keys = workspaceKeys(options.workspace, options.cwd)
  if (mode === 'workspace') {
    // 显式只要工作区但没有上下文时，不能退化成“不过滤”（会把所有工作区和全局都搜出来）
    if (!keys.size) return { global: false, workspaces: new Set() }
    return { global: false, workspaces: keys }
  }
  if (!keys.size) return null
  return { global: true, workspaces: keys }
}

/** 某页是否落在 allowedScopes 的结果里 */
export function pageAllowed(page, pages, allowed) {
  if (!allowed) return true
  const info = pageScope(page, pages)
  if (info.scope === GLOBAL) return allowed.global
  return allowed.workspaces === null ? true : allowed.workspaces.has(info.workspace)
}

/**
 * 消息/情节里的 project 可能是旧纯路径哈希，也可能是新工作区 id。
 * 匹配时允许传数组（新建 id + legacy 路径哈希）以兼容旧 journal。
 */
export function projectMatches(value, project) {
  if (Array.isArray(project)) return Boolean(value) && project.includes(value)
  return Boolean(value) && value === project
}

/** 事件里读出的显式范围；非法/缺省返回 null（交给调用方回退继承） */
export function eventScope(event) {
  if (event?.scope === GLOBAL) return { scope: GLOBAL, workspace: null }
  if (event?.scope === WORKSPACE) {
    const workspace = normalizeWorkspace(event.workspace)
    return workspace ? { scope: WORKSPACE, workspace } : null
  }
  return null
}

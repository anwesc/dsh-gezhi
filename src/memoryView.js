/**
 * 记忆索引视图（设置页「记忆健康」用）。
 *
 * memoryIndex 每次只算「全局 + 当前工作区」两块；这里把每个范围分开算一遍，
 * 让人能看见全局、各工作区真正会注入什么，而不是只有一个体检分数。
 * 纯函数：只读 state，不写事件，不调模型。
 */
import { MEMORY, isActive, memoryIndex } from './memory.js'
import { LEGACY_PREFIX, pageScope, scopeKeyOf } from './scope.js'

/** 没拿到工作区标题时的兜底：旧名直接用 slug，新 id 显示前 8 位 */
export function defaultWorkspaceLabel(workspace) {
  const id = String(workspace ?? '')
  if (id.startsWith(LEGACY_PREFIX)) return id.slice(LEGACY_PREFIX.length) || id
  return id ? `${id.slice(0, 8)}…` : '工作区'
}

/**
 * @param {object} state 重放后的状态
 * @param {number} nowMs
 * @param {{ memory?: object, labels?: Record<string, string> }} options
 * @returns {{ now: number, scopes: Array<object>, total: { scopes: number, pages: number, lines: number, candidates: number, omitted: number } }}
 */
export function buildMemoryView(state, nowMs = Date.now(), options = {}) {
  const memory = { ...MEMORY, ...(options.memory ?? {}) }
  const labels = options.labels ?? {}
  const pages = state?.pages ?? {}
  const scopes = new Map()

  // 只列出还有生效记忆的范围；全局永远在（可能是 0 行，也得让人看见空在哪）
  for (const page of Object.values(pages)) {
    if (!isActive(page)) continue
    const info = pageScope(page, pages)
    const key = scopeKeyOf(info)
    const item = scopes.get(key) ?? {
      key,
      scope: info.scope,
      workspace: info.workspace ?? null,
      legacy: info.legacy === true,
      manual: Boolean(state?.indexOverrides?.[key]),
      pages: 0,
    }
    item.pages += 1
    scopes.set(key, item)
  }
  if (!scopes.has('global')) {
    scopes.set('global', { key: 'global', scope: 'global', workspace: null, legacy: false, manual: Boolean(state?.indexOverrides?.global), pages: 0 })
  }

  const list = []
  for (const item of scopes.values()) {
    const index = item.scope === 'global'
      ? memoryIndex(state, nowMs, '', { ...memory, scope: 'global' })
      : memoryIndex(state, nowMs, '', { ...memory, scope: 'workspace', workspace: item.workspace })
    const block = item.scope === 'global' ? index.blocks.global : index.blocks.workspace
    const budget = {
      chars: Number(item.scope === 'global' ? memory.globalMaxChars : memory.indexMaxChars) || 0,
    }
    const selectedPaths = new Set(block.selected.map((entry) => entry.path))
    const scopePages = Object.values(pages)
      .filter((page) => isActive(page) && scopeKeyOf(pageScope(page, pages)) === item.key)
    const available = new Set(scopePages.map((page) => page.path))
    const override = state?.indexOverrides?.[item.key]
    // 自选覆盖里可能选了超过预算的路径；编辑时要把完整勾选清单交回给界面，
    // 不能只拿「实际挤进索引的行」，否则一打开编辑器就会悄悄丢掉超额的选择。
    const pickedPaths = Array.isArray(override?.paths)
      ? override.paths.filter((path) => available.has(path))
      : [...selectedPaths]
    const picked = new Set(pickedPaths)
    const choices = scopePages
      .map((page) => ({
        path: page.path,
        title: page.title ?? '',
        gist: page.gist ?? '',
        pinned: Boolean(page.pinned || page.salience === 1),
        selected: picked.has(page.path),
      }))
    list.push({
      ...item,
      label: item.scope === 'global' ? '全局' : (labels[item.workspace] || defaultWorkspaceLabel(item.workspace)),
      entries: block.lines.map((text, i) => ({ text, ...block.selected[i] })),
      usedChars: block.lines.reduce((sum, line) => sum + line.length, 0),
      pickedPaths,
      choices,
      candidates: block.candidates,
      omitted: block.omitted,
      budget,
    })
  }

  // 全局在最前；其余按真正进了索引的行数、页数排序，再按名称排序
  list.sort((a, b) => (a.scope === 'global' ? 0 : 1) - (b.scope === 'global' ? 0 : 1)
    || b.entries.length - a.entries.length
    || b.pages - a.pages
    || String(a.label).localeCompare(String(b.label), 'zh-CN'))

  return {
    now: nowMs,
    scopes: list,
    total: {
      scopes: list.length,
      pages: list.reduce((sum, item) => sum + item.pages, 0),
      lines: list.reduce((sum, item) => sum + item.entries.length, 0),
      candidates: list.reduce((sum, item) => sum + item.candidates, 0),
      omitted: list.reduce((sum, item) => sum + item.omitted, 0),
    },
  }
}

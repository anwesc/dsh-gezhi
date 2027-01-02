/**
 * 后台整理模型偏好的读写（给「格·记忆」设置页的「后台模型」卡片用）。
 *
 * 偏好本身存在 DSH 配置档的 auxiliary-model-gezhi-background 行（auxiliaryModel 槽位），
 * 卡片只是换一个入口去改同一份偏好：读取走 configEditor.entries()，写入走
 * configEditor.edit()，和 DSH 自己的辅助模型设置完全一致，下一次后台调用就生效。
 */
import { BACKGROUND_TASK_ID } from './modelSlot.js'

export const BACKGROUND_MODEL_ROW_ID = `auxiliary-model-${BACKGROUND_TASK_ID}`
export const BACKGROUND_MODEL_TASK_ID = BACKGROUND_TASK_ID

/** 模型选择：'primary' / 'auxiliary' / { provider, model }；其余一律拒绝。 */
export function normalizeModelChoice(value) {
  if (value === 'primary' || value === 'auxiliary') return value
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const provider = String(value.provider ?? '').trim()
    const model = String(value.model ?? '').trim()
    if (!provider || !model) return null
    if (/[\u0000-\u001f]/.test(provider) || /[\u0000-\u001f]/.test(model)) return null
    return { provider, model }
  }
  return null
}

export function sameModelChoice(left, right) {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  return left.provider === right.provider && left.model === right.model
}

function findEntry(editor, id) {
  if (!editor || typeof editor.entries !== 'function') return null
  try {
    return (editor.entries() ?? []).find((entry) => entry?.options?.id === id) ?? null
  } catch {
    return null
  }
}

function cleanEffort(value) {
  if (value === undefined || value === null) return undefined
  const text = String(value).trim()
  if (!text) return undefined
  if (text.length > 40 || /[\u0000-\u001f]/.test(text)) return null
  return text
}

/** 当前生效的模型选择（缺省时按任务声明：primary + 最低推理强度）。 */
export function readBackgroundModelChoice(ctx) {
  const editor = ctx?.get?.('configEditor')
  const entry = findEntry(editor, BACKGROUND_MODEL_ROW_ID)
  const raw = entry?.options?.config && typeof entry.options.config === 'object' ? entry.options.config : {}
  const model = normalizeModelChoice(raw.model) ?? 'primary'
  const effort = cleanEffort(raw.reasoningEffort)
  return {
    model,
    reasoningEffort: effort ?? null,
    editable: Boolean(editor && entry && typeof editor.edit === 'function'),
    rowId: BACKGROUND_MODEL_ROW_ID,
    taskId: BACKGROUND_MODEL_TASK_ID,
  }
}

function levelsOf(info) {
  return (info?.reasoning?.efforts ?? [])
    .filter((item) => item && typeof item.id === 'string')
    .map((item) => ({ id: item.id, name: String(item.name ?? item.id) }))
}

async function resolveEfforts(llm, provider, model) {
  if (!provider || !model || typeof llm?.resolveModelInfo !== 'function') return []
  try {
    return levelsOf(await llm.resolveModelInfo(provider, model))
  } catch {
    return []
  }
}

async function defaultSelection(ctx) {
  try {
    const selection = ctx?.get?.('agentDefaultModel')?.currentSelection?.()
    if (!selection) return null
    const provider = selection.provider ?? selection.selection?.provider
    const model = selection.model ?? selection.selection?.model
    if (!provider || !model) return null
    return { provider, model }
  } catch {
    return null
  }
}

/** 「跟随辅助模型」时用来预览推理等级的路线：读共用 auxiliary-model 配置的候选顺序。 */
async function auxiliaryRoute(ctx, catalog, defaultRoute) {
  const editor = ctx?.get?.('configEditor')
  const entry = findEntry(editor, 'auxiliary-model')
  const raw = entry?.options?.config && typeof entry.options.config === 'object' ? entry.options.config : {}
  const shared = raw.model
  const direct = normalizeModelChoice(shared)
  if (direct && typeof direct === 'object') return direct
  if (direct === 'primary') return defaultRoute
  const candidates = Array.isArray(raw.candidates) && raw.candidates.length
    ? raw.candidates.map((item) => normalizeModelChoice(item)).filter((item) => item && typeof item === 'object')
    : [{ provider: 'deepseek-account', model: 'deepseek-flash' }, { provider: 'deepseek-official', model: 'deepseek-flash' }]
  for (const candidate of candidates) {
    if (catalog.has(`${candidate.provider}/${candidate.model}`)) return candidate
  }
  for (const candidate of candidates) {
    try {
      const llm = ctx?.get?.('llm')
      if (llm?.isModelInCatalog && await llm.isModelInCatalog(candidate.provider, candidate.model)) return candidate
    } catch {
      // 换下一个候选
    }
  }
  return defaultRoute
}

async function previewEfforts(ctx, choice, catalog, defaultRoute) {
  let route = null
  if (choice.model === 'primary') route = defaultRoute
  else if (choice.model === 'auxiliary') route = await auxiliaryRoute(ctx, catalog, defaultRoute)
  else route = normalizeModelChoice(choice.model)
  if (!route || typeof route !== 'object') return []
  const fromCatalog = catalog.get(`${route.provider}/${route.model}`)
  return fromCatalog ?? await resolveEfforts(ctx?.get?.('llm'), route.provider, route.model)
}

/**
 * 给设置页卡片的数据：当前选择、可选的提供方 / 模型 / 推理等级，以及主模型与默认路线。
 */
export async function readBackgroundModelState(ctx) {
  const choice = readBackgroundModelChoice(ctx)
  const llm = ctx?.get?.('llm')
  const defaultRoute = await defaultSelection(ctx)
  const catalog = new Map()
  const providers = []
  if (llm && typeof llm.listProviders === 'function') {
    let listed = []
    try {
      listed = await llm.listProviders()
    } catch {
      listed = []
    }
    for (const provider of Array.isArray(listed) ? listed : []) {
      const id = String(provider?.id ?? '').trim()
      if (!id) continue
      let models = []
      if (typeof llm.listModels === 'function') {
        try {
          models = await llm.listModels(id)
        } catch {
          models = []
        }
      }
      const rows = []
      for (const model of Array.isArray(models) ? models : []) {
        const modelId = String(model?.id ?? '').trim()
        if (!modelId) continue
        const efforts = await resolveEfforts(llm, id, modelId)
        catalog.set(`${id}/${modelId}`, efforts)
        rows.push({ id: modelId, name: String(model?.name ?? modelId), efforts })
      }
      if (rows.length) providers.push({ id, name: String(provider?.name ?? id), models: rows })
    }
  }
  const effortByChoice = {
    primary: await previewEfforts(ctx, { model: 'primary' }, catalog, defaultRoute),
    auxiliary: await previewEfforts(ctx, { model: 'auxiliary' }, catalog, defaultRoute),
  }
  const efforts = typeof choice.model === 'string'
    ? effortByChoice[choice.model]
    : await previewEfforts(ctx, choice, catalog, defaultRoute)
  return {
    ok: true,
    available: choice.editable,
    reason: choice.editable ? undefined : '当前 DSH 没有可用的辅助模型偏好行（需要 DSH 0.4+ 并重启过一次）',
    current: { model: choice.model, reasoningEffort: choice.reasoningEffort },
    editable: choice.editable,
    rowId: choice.rowId,
    taskId: choice.taskId,
    primary: defaultRoute,
    providers,
    effortByChoice,
    efforts,
    defaults: { model: 'primary', effort: 'lowest' },
  }
}

/**
 * 保存模型选择。写入的是 DSH 自己的偏好行，所以要和 DSH 设置页一致：
 * 模型必须是当前目录里的路线，推理强度留空表示「最低可用」。
 */
export async function saveBackgroundModelChoice(ctx, input) {
  const editor = ctx?.get?.('configEditor')
  const entry = findEntry(editor, BACKGROUND_MODEL_ROW_ID)
  if (!editor || typeof editor.edit !== 'function' || !entry) {
    throw new Error('当前 DSH 没有可用的模型偏好行（需要 DSH 0.4+ 并重启过一次）')
  }
  const model = normalizeModelChoice(input?.model)
  if (!model) throw new Error('模型必须是 primary / auxiliary，或 { provider, model }')
  if (typeof model === 'object') {
    const llm = ctx?.get?.('llm')
    let known = typeof llm?.isModelInCatalog !== 'function'
    if (!known) {
      try {
        known = await llm.isModelInCatalog(model.provider, model.model)
      } catch {
        known = false
      }
    }
    if (!known) throw new Error(`模型不在当前可用列表里：${model.provider}/${model.model}`)
  }
  const effort = cleanEffort(input?.reasoningEffort)
  if (effort === null) throw new Error('推理强度参数不合法（最多 40 个字符，不能有控制字符）')
  await editor.edit(entry, (current) => {
    const next = { ...(current && typeof current === 'object' && !Array.isArray(current) ? current : {}), model }
    if (effort === undefined) delete next.reasoningEffort
    else next.reasoningEffort = effort
    return next
  })
  return readBackgroundModelChoice(ctx)
}

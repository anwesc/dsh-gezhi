/**
 * 后台整理（用户模型 / 性格成长 / 自动巩固 / 依据核对）用的模型槽位。
 *
 * 走 DSH 的 auxiliaryModel 机制：在「插件 → 格·记忆」的模型设置行里单独给这些后台任务
 * 指定 provider / model / 推理强度，不用改主对话模型。任务默认跟随主模型（primary），
 * 推理强度用所选模型支持的最低等级（lowest），避免把主会话的高思考等级带进后台。
 *
 * 找不到 @deepseek-ai/dsh-auxiliary-model 包或 auxiliaryModel 服务时安静退回原行为
 * （pickModel 仍按会话当前模型 / 宿主默认模型调用），旧版 DSH 与单测不受影响。
 */
import { createRequire } from 'node:module'
import { join } from 'node:path'

export const BACKGROUND_TASK_ID = 'gezhi-background'

/** 声明给 auxiliaryModel 的任务描述；id 对应 cordis.patch.yml 的 auxiliary-model-<id> 行。 */
export const BACKGROUND_TASK = Object.freeze({
  id: BACKGROUND_TASK_ID,
  defaultModel: 'primary',
  defaultEffort: 'lowest',
  label: {
    en: 'Ge · Memory background tasks',
    zh: '格·记忆后台整理',
  },
})

const slots = new WeakMap()

function resolvePackage() {
  const require = createRequire(import.meta.url)
  const anchors = [
    undefined,
    process.env.DSH_INSTALL_DIR,
    process.env.DSH_PROFILE_DIR,
    // 桌面版 Electron：包在 app.asar/dsh/node_modules 里，环境变量缺失时也能找到
    process.resourcesPath ? join(process.resourcesPath, 'app.asar', 'dsh') : undefined,
  ]
  for (const anchor of anchors) {
    try {
      const resolved = anchor
        ? require.resolve('@deepseek-ai/dsh-auxiliary-model', { paths: [anchor] })
        : require.resolve('@deepseek-ai/dsh-auxiliary-model')
      if (resolved) return resolved
    } catch {
      // 换下一个锚点
    }
  }
  return null
}

function loadAuxiliaryModel() {
  try {
    const resolved = resolvePackage()
    if (!resolved) return null
    const mod = createRequire(import.meta.url)(resolved)
    const cls = mod?.AuxiliaryModel ?? mod?.default
    return cls && typeof cls.bindSlot === 'function' ? cls : null
  } catch {
    return null
  }
}

/** 登记一个已经创建好的槽位句柄（测试接缝；也可在宿主里替换）。 */
export function registerBackgroundModelSlot(ctx, slot) {
  if (!ctx || typeof ctx !== 'object' || !slot || typeof slot.resolve !== 'function') return null
  slots.set(ctx, slot)
  return slot
}

/** 取当前 ctx 上的槽位句柄；没有绑定返回 null。 */
export function backgroundModelSlotOf(ctx) {
  if (!ctx || typeof ctx !== 'object') return null
  return slots.get(ctx) ?? null
}

/**
 * 在插件 ctx 上声明并绑定后台模型槽位。
 * 只有当宿主提供 auxiliaryModel 服务且能找到它的类时才登记；否则返回 null。
 */
export function bindBackgroundModelSlot(ctx, log, options = {}) {
  if (!ctx) return null
  const AuxiliaryModel = (options.load ?? loadAuxiliaryModel)()
  if (!AuxiliaryModel) {
    // 旧版 DSH 没有辅助模型服务时安静退回；有服务却找不到包才值得留一条警告。
    let hasService = false
    try {
      hasService = Boolean(ctx.get?.('auxiliaryModel'))
    } catch {
      hasService = false
    }
    if (hasService) {
      log?.warn?.('[personality] 找不到 @deepseek-ai/dsh-auxiliary-model，后台整理模型设置不可用（继续跟随会话模型）')
    }
    return null
  }
  try {
    // 第三参默认 'bundle'：模型行显示在「插件 → 格·记忆」的页签里（对应自身 bundle 的 patch 行）。
    const slot = AuxiliaryModel.bindSlot(ctx, BACKGROUND_TASK)
    return registerBackgroundModelSlot(ctx, slot)
  } catch (error) {
    log?.warn?.(`[personality] 绑定后台模型槽位失败（继续跟随会话模型）：${error.message}`)
    return null
  }
}

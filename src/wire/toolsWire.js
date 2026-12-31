/**
 * 工具注册：把 persona_* 工具接到状态核心、召回上下文和导出上。
 * 注册必须同步：宿主 defineTool 解析不到时退回本地实现，
 * 绝不能让工具静默消失（注入还在、模型却写不了记忆）。
 */
import { writeExportZip } from '../bundle.js'
import { renderProfile, writeUserModel } from '../render.js'
import { writeFileAtomic } from '../store.js'
import { registerPersonaTools } from '../tools.js'
import { growthTodayTotal } from '../growth.js'

/**
 * @param {{ ctx: any, toolFactory: Function, cfg: object, dataDir: string, deviceId: string, paths: { exportDoc: string },
 *   refresh: Function, record: Function, recallContext: any, findAgent: Function, sessionCwd: Function, projectId?: Function, log: any }} deps
 */
export function registerToolsWire({ ctx, toolFactory, cfg, dataDir, deviceId, paths, refresh, record, recallContext, findAgent, sessionCwd, projectId, log, reviewGrowth }) {
  const view = () => ({ mood: cfg.mood, name: cfg.name, userName: cfg.userName })
  const repoOf = id => id ? recallContext.peek(id)?.cwd ?? sessionCwd(findAgent(id)) : undefined
  try {
    registerPersonaTools(ctx, toolFactory, {
      dataDir,
      deviceId,
      refresh,
      record,
      verifyEvidence: (quote, id) => recallContext.peek(id)?.evidence?.verify(quote) ?? false,
      getConfig: () => cfg,
      render: (state) => renderProfile(state, Date.now(), view()),
      writeExport: (text) => {
        const file = paths.exportDoc
        writeFileAtomic(file, text)
        return file
      },
      writeUserModel: (state) => writeUserModel(dataDir, state, Date.now(), view()),
      repo: repoOf,
      workspace: id => (projectId ? projectId(repoOf(id)) : undefined),
      getRecallDebug: recallContext.readDebug,
      writeExportZip: (state) => writeExportZip(dataDir, state, Date.now(), view()),
      userName: () => cfg.userName,
      growthToday: (axis) => growthTodayTotal(refresh().scan?.events ?? [], axis, Date.now()),
      reviewGrowth,
    })
    log.info?.('[personality] 工具已注册：persona_state / persona_seed / persona_pin / persona_bond / persona_grow / persona_growth_review / persona_shift / persona_remember / persona_observe / persona_recall / persona_digest / persona_forget / persona_reset / persona_export')
  } catch (error) {
    log.warn?.('[personality] 工具注册失败：' + error.message)
  }
}

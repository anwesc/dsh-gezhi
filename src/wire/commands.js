/**
 * 会话命令：`/personality proactive on|off|status|clear|workspace on|off`。
 * 只影响当前会话（或当前工作区默认），不动全局配置。
 */

/**
 * @param {{ ctx: any, cfg: object, sessionGate: any, sessionCwd: (agent: any) => string | undefined }} deps
 */
export function registerCommands({ ctx, cfg, sessionGate, sessionCwd }) {
  ctx.inject?.(['commands'], (cmdCtx) => {
    const register = () =>
      cmdCtx.commands?.register?.({
        name: 'personality',
        description: '格·记忆：本会话的主动开口开关（/personality proactive on|off|status）',
        handler: ({ agent, rawInput } = {}) => {
          try {
            const id = agent?.id
            if (!id) return { kind: 'error', text: '拿不到当前会话 id，没法记住这个开关。' }
            const arg = String(rawInput ?? '').trim().toLowerCase()
            const globalOn = cfg.proactive?.enabled !== false
            const cwd = sessionCwd(agent)
            if (!arg || arg === 'status' || arg === 'proactive status') {
              const status = sessionGate.describe(id, globalOn, cwd)
              const overrideText = status.override === undefined ? '默认' : status.override ? '显式开' : '显式关'
              const workspaceText = status.workspaceDisabled ? '，此工作区默认关' : ''
              return {
                kind: 'success',
                text: `主动开口：${status.effective ? '开' : '关'}（本会话${overrideText}${workspaceText}，全局${globalOn ? '开' : '关'}）`,
              }
            }
            if (arg === 'on' || arg === 'proactive on') {
              sessionGate.setOverride(id, true)
              return { kind: 'success', text: '本会话已允许主动开口。' }
            }
            if (arg === 'off' || arg === 'proactive off') {
              sessionGate.setOverride(id, false)
              return { kind: 'success', text: '本会话已关闭主动开口（全局配置不变）。' }
            }
            if (arg === 'clear' || arg === 'reset') {
              sessionGate.clearOverride(id)
              return { kind: 'success', text: '已清掉本会话的覆盖，回到全局默认。' }
            }
            if (arg === 'workspace off' || arg === 'workspace-off' || arg === 'workspace on' || arg === 'workspace-on') {
              const off = arg === 'workspace off' || arg === 'workspace-off'
              if (!sessionGate.setWorkspace(cwd, off)) {
                return { kind: 'error', text: '这个会话没有工作区目录，改不了工作区默认。' }
              }
              return { kind: 'success', text: off ? '此工作区默认关闭主动开口。' : '此工作区默认开启主动开口。' }
            }
            return { kind: 'error', text: '用法：/personality proactive on | off | status | clear | workspace on | workspace off' }
          } catch (error) {
            return { kind: 'error', text: `会话开关失败：${error.message}` }
          }
        },
      })
    if (typeof cmdCtx.effect === 'function') {
      cmdCtx.effect(() => {
        const dispose = register()
        return () => dispose?.()
      }, 'personality.command()')
    } else {
      register()
    }
  })
}

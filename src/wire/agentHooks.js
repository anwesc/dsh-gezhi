/**
 * 主动开口 / 回合收口：每个 agent 自己订阅工具结果与回合结束（DSH 的 tools/result
 * 按 agent 作用域分发，挂在根 ctx 上收不到）。主动开口只对用户会话生效。
 */
import { join } from 'node:path'
import { ActivityTracker, ProactiveNudge } from '../proactive.js'

/**
 * @param {any} ctx
 * @param {{ cfg: any, log: any, worklogBuffer: any, episodeBuffer: any,
 *   flushWorklog: Function, writeEpisode: Function, getConsolidation: () => any, getUserReview?: () => any,
 *   getGrowthReview?: () => any,
 *   refresh: Function, record: Function, sessionGate: any, sessionCwd: Function,
 *   setTracker: (tracker: any) => void }} deps
 */
export function registerAgentHooks(ctx, deps) {
  const {
    cfg, log, worklogBuffer, episodeBuffer, flushWorklog, writeEpisode, getConsolidation, getUserReview, getGrowthReview,
    refresh, record, sessionGate, sessionCwd, setTracker,
  } = deps
  const hookedAgents = new WeakSet()

  /** 给一个 agent 挂上回合收口（工作记录 / 情节 / 自动巩固）。 */
  function attachAgentHooks(agent) {
    if (!agent || !agent.id || hookedAgents.has(agent)) return
    if (typeof agent.ctx?.on !== 'function') return
    hookedAgents.add(agent)
    try {
      const install = () => {
        let offTool = () => {}
        let offStop = () => {}
        try {
          offTool = agent.ctx.on('tools/result', (exec) => {
            try {
              if (cfg.worklog?.enabled === false) return
              const agentId = exec?.agent?.id ?? agent.id
              worklogBuffer.record(agentId, exec?.name, exec?.arguments)
            } catch (error) {
              log.warn?.(`[personality] 记录工具调用失败：${error.message}`)
            }
          })
        } catch (error) {
          log.warn?.(`[personality] 订阅 tools/result 失败：${error.message}`)
        }
        try {
          offStop = agent.ctx.on('agent/turn-stopping', (payload) => {
            const target = payload?.agent ?? agent
            try {
              flushWorklog(target)
            } catch (error) {
              log.warn?.(`[personality] 回合结束时写工作记录失败：${error.message}`)
            }
            try {
              for (const episode of episodeBuffer.flushAll(Date.now())) writeEpisode(episode)
            } catch (error) {
              log.warn?.(`[personality] 回合结束时封情节失败：${error.message}`)
            }
            getConsolidation()?.onTurnEnd()
            try {
              getUserReview?.()?.onTurnEnd?.(target)
            } catch (error) {
              log.warn?.(`[personality] 用户模型整理计时失败：${error.message}`)
            }
            try {
              getGrowthReview?.()?.onTurnEnd?.(target)
            } catch (error) {
              log.warn?.(`[personality] 性格成长计时失败：${error.message}`)
            }
          })
        } catch (error) {
          log.warn?.(`[personality] 订阅 agent/turn-stopping 失败：${error.message}`)
        }
        return () => {
          try {
            offTool?.()
          } catch {
            // 已经断了就算了
          }
          try {
            offStop?.()
          } catch {
            // 已经断了就算了
          }
        }
      }
      // 正常走 effect 拿清理函数；个别会话上下文没有 effect 时直接挂，别让收口静默失效
      if (typeof agent.ctx.effect === 'function') agent.ctx.effect(install)
      else install()
    } catch (error) {
      log.warn?.(`[personality] 挂回合收口失败：${error.message}`)
    }
  }

  ctx.effect?.(() => {
    const agents = ctx.agents
    const trackerLocal = agents && typeof agents.list === 'function'
      ? new ActivityTracker({ agents, logger: log })
      : null
    if (trackerLocal) setTracker(trackerLocal)
    const nudgedAgents = new WeakSet()

    /** 给一个会话挂上主动开口守卫；已挂过的不重复挂（热重载与 agent/created 可能同时遇到同一个 agent）。 */
    function attachProactive(agent) {
      if (!agent || !trackerLocal || nudgedAgents.has(agent)) return
      if (typeof agent.ctx?.on !== 'function' || typeof agent.ctx?.effect !== 'function') return
      nudgedAgents.add(agent)
      try {
        agent.ctx.effect(() => {
          const nudge = new ProactiveNudge(agent, {
            readConfig: () => cfg.proactive,
            getState: () => refresh().state,
            getMemory: () => cfg.memory,
            agentName: () => cfg.name,
            userName: () => cfg.userName,
            record,
            agents,
            tracker: trackerLocal,
            logger: log,
            lockPath: join(cfg.dshHome, 'proactive-cooldown.json'),
            pollIntervalMs: cfg.proactive?.pollIntervalMs,
            isEnabled: () => sessionGate.proactiveEnabled(agent.id, cfg.proactive?.enabled !== false, sessionCwd(agent)),
          })
          nudge.start()
          return () => nudge.dispose()
        })
      } catch (error) {
        nudgedAgents.delete(agent)
        log.warn?.(`[personality] 挂主动开口失败：${error.message}`)
      }
    }

    // 插件是热加载的，已有的会话不会再触发 agent/created，得补挂一次。
    try {
      for (const agent of agents?.list?.() ?? []) {
        if (!agent) continue
        attachAgentHooks(agent)
        trackerLocal?.attach(agent)
        attachProactive(agent)
      }
    } catch (error) {
      log.warn?.(`[personality] 遍历已有会话失败：${error.message}`)
    }

    if (typeof ctx.on !== 'function') return () => trackerLocal?.dispose()
    let off = () => {}
    try {
      off = ctx.on('agent/created', ({ agent } = {}) => {
        try {
          if (!agent) return
          attachAgentHooks(agent)
          if (!trackerLocal) return
          trackerLocal.attach(agent)
          attachProactive(agent)
        } catch (error) {
          log.warn?.(`[personality] 挂主动开口失败：${error.message}`)
        }
      })
    } catch (error) {
      log.warn?.(`[personality] 订阅 agent/created 失败：${error.message}`)
    }
    return () => {
      try {
        off?.()
      } catch {
        // 已经断了就算了
      }
      trackerLocal?.dispose()
    }
  }, 'personality.agent-hooks()')
}

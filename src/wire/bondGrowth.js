/**
 * 关系自动结算的薄接线：纯规则在 src/bond.js。
 * 启动时和每轮对话后调用；达标就写一条 bond up 事件（同一时刻最多升一级）。
 */
import { autoGrowBond } from '../bond.js'

/**
 * @param {{ cfg: any, refresh: () => { state: any }, record: (event: object) => any, log?: any, now?: () => number }} deps
 * @returns {(at?: number) => object | null}
 */
export function createBondSettler({ cfg, refresh, record, log, now = () => Date.now() }) {
  return function settleBond(at = now()) {
    try {
      const { state } = refresh()
      const event = autoGrowBond(state, at, cfg?.bond)
      if (!event) return null
      record({ ...event, when: new Date(at) })
      const after = refresh().state
      log?.info?.(`[personality] 关系自动成长：Lv.${state.bond?.level ?? 0} → Lv.${after.bond?.level ?? 0}`)
      return event
    } catch (error) {
      log?.warn?.(`[personality] 关系自动结算失败：${error.message}`)
      return null
    }
  }
}

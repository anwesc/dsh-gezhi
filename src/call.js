/**
 * 身份文案：配置文件里的 name / userName 是唯一来源；旧 state.profile 只作迁移回退。
 *
 * 早先版本把 seed 时记的 `profile.userCall` 当成准绳、配置只兜底，改名或换称呼就会两处打架。
 */
export const DEFAULT_USER_CALL = '老大'

export function userCall(state, configured = '') {
  const fromConfig = String(configured ?? '').trim()
  if (fromConfig) return fromConfig
  const recorded = state?.profile?.userCall
  if (typeof recorded === 'string' && recorded.trim()) return recorded.trim()
  return DEFAULT_USER_CALL
}

/** 人格自己的名字：同样以配置为第一位；空串交给调用方决定默认文案。 */
export function personaName(state, configured = '') {
  const fromConfig = String(configured ?? '').trim()
  if (fromConfig) return fromConfig
  return String(state?.profile?.name ?? '').trim()
}

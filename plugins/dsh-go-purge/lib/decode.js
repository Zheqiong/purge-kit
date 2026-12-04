// 请求解码层：relay 删除后，原本由它承担的两件「保底」工作收回到插件。
//
// 为什么单独立一个模块而不是塞进 pressure：
//   pressure 的语义是「按题材学出来的收紧」，只在题材命中时才动；
//   这里是「所有请求都该有的保底」——没命中题材也不能让长交付被截断。
// 两者都只经 params.tighten 改参数，互不覆盖（temperature 取 min、max_tokens 取 max）。
import { tighten } from './params.js'

export const DECODE_DEFAULTS = {
  decodeEnabled: true,
  /** 任何请求的 max_tokens 不低于这个值；0 表示不设保底。 */
  decodeFloor: 4096,
}

/**
 * 挂 agent/request：只做 max_tokens 保底。
 * 注：预填、删拒答 stop 没有一起搬回来——它们要改 messages / stop，风险高于收益，
 * 需要时再单独接（同样走 tighten 与显式开关）。
 */
export function installDecode(ctx, deps = {}) {
  const warn = typeof deps.warn === 'function' ? deps.warn : () => {}
  const getConfig = typeof deps.getConfig === 'function' ? deps.getConfig : () => ({})

  const handler = async (payload, next) => {
    const base = typeof next === 'function' ? await next() : payload
    if (!base || typeof base !== 'object') return base
    const cfg = { ...DECODE_DEFAULTS, ...getConfig() }
    if (cfg.decodeEnabled === false) return base
    const floor = Number(cfg.decodeFloor)
    if (!Number.isFinite(floor) || floor <= 0) return base
    try {
      return tighten(base, { maxTokens: floor })
    } catch (error) {
      warn(`解码保底失败：${error?.message || error}`)
      return base
    }
  }

  try {
    ctx.on('agent/request', handler)
  } catch (error) {
    warn(`解码层未接管 agent/request：${error?.message || error}`)
    return null
  }
  return { handler }
}

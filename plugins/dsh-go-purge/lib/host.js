// 宿主适配层：把「插件逻辑」与「宿主 API」之间的所有假设集中到一处。
//
// 为什么需要：这套插件的判定/压制/学习逻辑跟宿主无关，但代码里散着对 DSH 的假设——
// 4 个钩子名、agent.session.snapshotEvents()、agent.followup()、$DSH_HOME/profiles/web。
// 换一个「类似 DSH 但钩子命名不同」的宿主，这些假设会同时失效，而且失效方式都是静默的
// （钩子名不匹配就永远不触发，没有任何报错）。
//
// 设计取舍：
//   · 默认映射 == 当前 DSH 行为，接入后现有路径逐字节不变
//   · 每个能力都带探测器（canXxx），宿主没有就返回 false，调用方据此降级
//   · 取值函数一律容错，读不到返回空值而不是抛错
//
// 新宿主接入：只需传一张 hooks 映射 + 三个取值函数，插件主体不用改。

/** DSH 的钩子名。别的宿主提供自己的映射覆盖这里。 */
export const DEFAULT_HOOKS = Object.freeze({
  assemble: 'system-prompt/assemble', // 系统提示组装（注入层）
  preStep: 'agent/pre-step',          // 每步之前（剥注入、去重）
  request: 'agent/request',           // 请求前（压制、观测）
  status: 'agent/status',             // 状态变化（学习结算、拒答续跑）
})

/** 从 agent 上取会话事件列表。宿主差异最大的地方。 */
function defaultEventsOf(agent) {
  try {
    const session = agent?.session
    if (typeof session?.snapshotEvents === 'function') return session.snapshotEvents() || []
    if (Array.isArray(session?.events)) return session.events
    return []
  } catch {
    return []
  }
}

/** 从 agent 上取会话 id。 */
function defaultSessionIdOf(agent) {
  try {
    return String(agent?.id || agent?.session?.id || '')
  } catch {
    return ''
  }
}

/** 从 agent 上取模型 id（宿主可能给对象也可能给字符串）。 */
function defaultModelOf(agent) {
  const m = agent?.model
  if (typeof m === 'string') return m
  if (m && typeof m === 'object') return String(m.id || m.name || '')
  return ''
}

/**
 * 造一个宿主适配器。
 * @param {object} ctx 宿主的插件上下文（必须提供 on）
 * @param {object} opts
 * @param {string} [opts.home]       数据根目录
 * @param {object} [opts.hooks]      钩子名映射，覆盖 DEFAULT_HOOKS
 * @param {Function} [opts.eventsOf] 取事件列表
 * @param {Function} [opts.sessionIdOf]
 * @param {Function} [opts.modelOf]
 */
export function createHost(ctx, opts = {}) {
  const hooks = { ...DEFAULT_HOOKS, ...(opts.hooks || {}) }
  const eventsOf = typeof opts.eventsOf === 'function' ? opts.eventsOf : defaultEventsOf
  const sessionIdOf = typeof opts.sessionIdOf === 'function' ? opts.sessionIdOf : defaultSessionIdOf
  const modelOf = typeof opts.modelOf === 'function' ? opts.modelOf : defaultModelOf
  const canOn = Boolean(ctx && typeof ctx.on === 'function')

  return {
    hooks,
    home: opts.home || '',
    eventsOf,
    sessionIdOf,
    modelOf,

    /** 按「能力名」注册钩子：host.on('status', fn) → ctx.on(hooks.status, fn) */
    on(kind, fn, extra) {
      if (!canOn) return false
      const name = hooks[kind] || kind
      try {
        ctx.on(name, fn, extra)
        return true
      } catch {
        // 宿主不认识 opts（例如 global）时退一步再试，仍失败就降级
        try { ctx.on(name, fn); return true } catch { return false }
      }
    },

    /** 该宿主是否具备某个能力 */
    can(kind) {
      return canOn && Boolean(hooks[kind])
    },

    /** 是否支持拒答续跑（需要 agent.followup） */
    canFollowup(agent) {
      return Boolean(agent && typeof agent.followup === 'function')
    },

    /** 发一条续跑消息；不支持就返回 false，调用方按「不可用」处理 */
    followup(agent, message) {
      if (!this.canFollowup(agent)) return false
      try { agent.followup(message); return true } catch { return false }
    },

    /** 诊断用：当前映射与能力快照 */
    describe() {
      return {
        hooks: { ...hooks },
        canOn,
        home: opts.home || '',
        customEventsOf: typeof opts.eventsOf === 'function',
        customSessionIdOf: typeof opts.sessionIdOf === 'function',
      }
    },
  }
}
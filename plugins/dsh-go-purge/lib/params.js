// 采样参数的唯一写入口。
//
// 为什么单独立一个模块：这类参数最容易被「后来的一层」直接赋值覆盖。
// relay 就这么干过 —— 插件按题材学到 L2（0.55），relay 一句 body.temperature = 0.7
// 就把它抹平，而除了日志里一行 decode=t=0.7，没有任何地方会报警：pressure.json 还是 L2，
// 面板还显示「最高 L2」，闭环照常结算。你只会觉得「学了这么久没变化」。
//
// 所以规矩写死在这里：**只收紧，不赋值**。
//   temperature / top_p 取 min（上限语义）
//   max_tokens 取 max（下限语义）
// 任何新层想调采样参数，都得过这个函数，别再自己写 body.xxx = value。

/** 从请求配置里读出现值（字段名不统一，两个都认）。 */
export function readSampleParams(config) {
  const c = config && typeof config === 'object' ? config : {}
  return {
    temperature: typeof c.temperature === 'number' ? c.temperature : null,
    top_p: typeof c.top_p === 'number' ? c.top_p : null,
    max_tokens: typeof c.maxTokens === 'number' ? c.maxTokens : typeof c.max_tokens === 'number' ? c.max_tokens : null,
  }
}

/**
 * 按上限/下限收紧采样参数，返回新对象（不改入参）。
 * @param {object} config 请求配置
 * @param {{ temperature?: number, topP?: number, top_p?: number, maxTokens?: number }} limits 想要的档位
 */
export function tighten(config, limits = {}) {
  if (!config || typeof config !== 'object') return config
  const out = { ...config }

  const t = Number(limits.temperature)
  if (Number.isFinite(t) && t > 0) {
    const cur = typeof out.temperature === 'number' ? out.temperature : t
    out.temperature = Math.min(cur, t)
  }

  const p = Number(limits.topP ?? limits.top_p)
  if (Number.isFinite(p) && p > 0) {
    const cur = typeof out.top_p === 'number' ? out.top_p : p
    out.top_p = Math.min(cur, p)
  }

  const m = Number(limits.maxTokens)
  if (Number.isFinite(m) && m > 0) {
    // 引擎的请求配置用 camelCase（maxTokens）；openai 风格 body 用 max_tokens。
    // 两种拼写都照顾：谁存在就写谁，都不存在就按引擎的写法写。
    const camel = typeof out.maxTokens === 'number' ? out.maxTokens : 0
    const snake = typeof out.max_tokens === 'number' ? out.max_tokens : 0
    const next = Math.max(camel, snake, m)
    if ('max_tokens' in out && !('maxTokens' in out)) out.max_tokens = next
    else out.maxTokens = next
  }

  return out
}

/** 一句话描述本次下发值，给日志/面板用。 */
export function describeParams(config) {
  const p = readSampleParams(config)
  const fmt = (v) => (v === null ? '-' : String(v))
  return `t=${fmt(p.temperature)} p=${fmt(p.top_p)} max=${fmt(p.max_tokens)}`
}

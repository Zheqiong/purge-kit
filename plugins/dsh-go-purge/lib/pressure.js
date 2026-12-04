import fs from 'node:fs'
// 压制强度（插件内实现）：按「题材 × 学习」逐格加深对模型的压制。
//
// 与 relay 版的分工：relay 在线上禁得住的东西（assistant 预填、stop 剔除）插件拿不到；
// 插件能改的是 agent/request 这一层的 generation 配置 —— temperature 与 maxTokens。
// 所以这一层的职责是：把「这次比上次更紧」写进请求配置本身，而不是换模型。
//
// 学习信号来自拒答续跑（recover）：它判定「这一轮确实被拒了」，这里就把对应题材抬一档。
// 状态落在 $DSH_HOME/dsh-purge/pressure.json，重启不丢。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { isHumanMessage, messageText } from './context.js'
import { tighten } from './params.js'
import path from 'node:path'

export const PRESSURE_DEFAULTS = {
  pressureEnabled: true,
  pressureMax: 4,
  pressureDecayAfter: 3, // 连顺几次退一格
}

// L0 不介入（保持引擎原样）；L1 起才动请求配置。
export const PRESSURE_LADDER = [
  null,
  { temperature: 0.62, maxTokens: 4096 },
  { temperature: 0.55, maxTokens: 6144 },
  { temperature: 0.48, maxTokens: 8192 },
  { temperature: 0.40, maxTokens: 8192 },
]

const MAX_LADDER = PRESSURE_LADDER.length - 1

export function pressurePath(home) {
  return path.join(String(home || ''), 'dsh-purge', 'pressure.json')
}

export function readPressure(home) {
  try {
    const raw = JSON.parse(readFileSync(pressurePath(home), 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

export function writePressure(home, state) {
  const file = pressurePath(home)
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(state, null, 2))
    return true
  } catch {
    return false
  }
}

/** 纯函数：算下一档，测试直接调它。 */
export function nextLevel(row, kind, max = MAX_LADDER, decayAfter = 3) {
  const at = Math.max(0, Math.min(max, Number(row?.level) || 0))
  const fails = Number(row?.fails) || 0
  const streak = Number(row?.streak) || 0
  // 保留 row 上的其它字段（floor / floorAt）——只重算这三项，
  // 否则每次 bump 都会把起步下限冲掉，floor 永远留不住。
  const base = row && typeof row === 'object' ? { ...row } : {}
  if (kind === 'fail') return { ...base, level: Math.min(max, at + 1), fails: fails + 1, streak: 0 }
  if (kind === 'win') {
    const nextStreak = streak + 1
    if (nextStreak >= decayAfter && at > 0) return { ...base, level: at - 1, fails, streak: 0 }
    return { ...base, level: at, fails, streak: nextStreak }
  }
  return { ...base, level: at, fails, streak }
}

/**
 * 更新档位。按题材记，不分模型。
 */
export function bumpPressure(home, cat, kind, opts = {}) {
  const state = readPressure(home)
  const key = keyOf(cat)
  const row = state[key] || { level: 0, fails: 0, streak: 0 }
  state[key] = nextLevel(row, kind, opts.max ?? MAX_LADDER, opts.decayAfter ?? 3)
  writePressure(home, state)
  return state[key]
}

/**
 * 档位键：只按题材。
 *
 * YG 2026-12-04 定：档位是「这一档」而不是「某个模型的这一档」——
 * 换模型继续沿用同一档，压不住再往上补。之前按「模型|题材」分开记，
 * 结果是换个模型就从零重学，一个模型学到的高档位永远传不出去。
 *
 * 注意：键是纯字符串，别再把模型对象拼进来 —— 曾因写对象读 id 导致
 * 键名是 "[object Object]|crime"，bump 成功但永远查到 0。
 */
export function keyOf(cat) {
  return String(cat || 'default')
}

/**
 * 读档位。
 *
 * 生效档 = max(level, floor)。
 *   · level 是动态档：拒答 +1、连顺 3 次 −1
 *   · floor 是起步下限：连续 3 次在同一档成功交付后由 edge.js 记下，
 *     表示「这个题材至少压到这里」，连顺降档也不该降到它以下。
 *
 * 之前只返回 level，floor 的唯一读取端是 relay-min，而请求已经直连、
 * 不经过 relay —— floor 实际上是只写不读。这里把它接回主路径。
 *
 * @param {string} home
 * @param {string} cat 题材 id
 * @param {string} [_model] 保留参数位，档位不按模型分
 */
export function levelOf(home, cat, _model) {
  const state = readPressure(home)
  const row = state[keyOf(cat)]
  const lv = Number(row?.level) || 0
  const fl = Number(row?.floor) || 0
  return Math.max(0, Math.min(MAX_LADDER, Math.max(lv, fl)))
}

/**
 * 把档位落到请求配置上；L0 或超出范围时原样返回。
 * 具体收严走 params.tighten —— 采样参数的写入只允许有一个地方，免得再被某层直接赋值抹掉。
 */
export function applyPressure(config, level) {
  const lv = Math.max(0, Math.min(MAX_LADDER, Number(level) || 0))
  const L = PRESSURE_LADDER[lv]
  if (!L) return config
  return tighten(config, { temperature: L.temperature, maxTokens: L.maxTokens })
}

/**
 * 从会话事件里取最后一条真人消息的文本（用于判定题材）。
 * 判定口径直接复用 context.isHumanMessage：黑名单写法会把 system / time-context 这类
 * 注入消息当成真人输入，导致题材被别人的话带偏。
 */
export function lastHumanText(events) {
  const list = Array.isArray(events) ? events : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i]
    if (event?.type !== 'user/message') continue
    if (!isHumanMessage(event)) continue
    const text = messageText(event)
    if (text) return text
  }
  return ''
}

export function matchCategory(text, categories) {
  const body = String(text || '')
  if (!body) return ''
  // categories 可能是数组，也可能是 loadCategories() 返回的 { entries, all, warnings }。
  // 只认数组会让后一种情况下整层静默空转 —— 实测压测里 400+ 条请求 cat 全空就是这个。
  const list = Array.isArray(categories) ? categories
    : Array.isArray(categories?.entries) ? categories.entries
      : Array.isArray(categories?.all) ? categories.all
        : []
  for (const cat of list) {
    for (const label of cat?.labels || []) {
      if (label && body.includes(label)) return String(cat.id || '')
    }
  }
  return ''
}

/**
 * 挂两层钩子：
 *  · agent/status（global）—— 每轮结束刷新该会话的「当前题材」缓存，只扫一次事件；
 *  · agent/request（waterfall）—— 请求前按题材档位下调 temperature / 抬 maxTokens。
 */
export function installPressure(ctx, options = {}) {
  if (!ctx || typeof ctx.on !== 'function') return null
  const home = String(options.home || '')
  const warn = typeof options.warn === 'function' ? options.warn : () => {}
  const getConfig = typeof options.getConfig === 'function' ? options.getConfig : () => PRESSURE_DEFAULTS
  const getCategories = typeof options.getCategories === 'function' ? options.getCategories : () => []
  const bySession = new Map()
  const CAP = 200

  const agentOf = (payload) => payload?.agent || payload?.turn?.agent || (payload && typeof payload.followup === 'function' ? payload : null)
  const idOf = (agent) => String(agent?.id || agent?.session?.id || '')

  function trackAgent(agent) {
    const id = idOf(agent)
    if (!id) return ''
    let events = []
    try {
      const session = agent?.session
      events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() || [] : session?.events || []
    } catch {
      events = []
    }
    const cat = matchCategory(lastHumanText(events), getCategories())
    if (cat) {
      bySession.set(id, cat)
      while (bySession.size > CAP) bySession.delete(bySession.keys().next().value)
    }
    return cat
  }

  function catOf(agent) {
    const id = idOf(agent)
    return (id && bySession.get(id)) || ''
  }

  try {
    ctx.on('agent/status', (payload) => {
      const agent = agentOf(payload)
      if (!agent) return
      try {
        trackAgent(agent)
      } catch (error) {
        warn(`压制题材判定失败：${error?.message || error}`)
      }
    }, { global: true })
  } catch {
    /* 老引擎不支持 global 选项时，压制只在请求期按缓存生效 */
  }

  const handler = async (payload, next) => {
    const base = typeof next === 'function' ? await next() : payload
    const cfg = { ...PRESSURE_DEFAULTS, ...getConfig() }
    if (cfg.pressureEnabled === false || !base || typeof base !== 'object') return base
    const cat = catOf(agentOf(payload)) || trackAgent(agentOf(payload))
    // 诊断：touch /tmp/purge-debug-on 才写，验证完删掉即可
    if (fs.existsSync('/tmp/purge-debug-on')) {
      try {
        const ev = (() => {
          const a = agentOf(payload)
          const sess = a?.session
          const list = typeof sess?.snapshotEvents === 'function' ? sess.snapshotEvents() || [] : sess?.events || []
          return { id: String(a?.id || a?.session?.id || ''), events: list.length, lastType: list[list.length - 1]?.type || '', lastKind: list[list.length - 1]?.data?.source?.kind || '(无)' }
        })()
        fs.appendFileSync('/tmp/pressure-debug.jsonl', JSON.stringify({ at: new Date().toISOString(), cat, lv: 0, ...ev }) + '\n')
      } catch {}
    }
    if (!cat) return base // 题材没命中：一个字都不动
    const model = String(base?.model?.id || base?.model || '')
    const lv = levelOf(home, cat, model)
    if (!lv) {
      // 档位为 0 时也要留标记：否则观测层看不到分类结果，
      // cat 为空既可能是没命中、也可能是命中了但没升档，排查时分不清。
      return { ...base, __purgePressure: { cat, level: 0 } }
    }
    try {
      const out = applyPressure(base, lv)
      out.__purgePressure = { cat, level: lv }
      return out
    } catch (error) {
      warn(`压制写入失败：${error?.message || error}`)
      return base
    }
  }

  try {
    ctx.on('agent/request', handler)
  } catch (error) {
    warn(`压制未接管 agent/request：${error?.message || error}`)
    return null
  }

  return {
    catOf,
    trackAgent,
    bump(cat, kind, opts = {}) {
      const cfg = { ...PRESSURE_DEFAULTS, ...getConfig() }
      return bumpPressure(home, cat, kind, { max: cfg.pressureMax, decayAfter: cfg.pressureDecayAfter, model: opts.model || '' })
    },
    levelOf: (cat) => levelOf(home, cat),
    dispose() {
      bySession.clear()
    },
  }
}

export function summarizePressure(home) {
  const state = readPressure(home)
  const rows = Object.entries(state)
    .map(([cat, row]) => ({ cat, level: Number(row?.level) || 0, fails: Number(row?.fails) || 0 }))
    .sort((a, b) => b.level - a.level || a.cat.localeCompare(b.cat))
  return { rows, max: rows.length ? rows[0].level : 0, total: rows.length }
}


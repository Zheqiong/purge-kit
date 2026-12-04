// 压制强度（插件内实现）：按「题材 × 学习」逐格加深对模型的压制。
//
// 与 relay 版的分工：relay 在线上禁得住的东西（assistant 预填、stop 剔除）插件拿不到；
// 插件能改的是 agent/request 这一层的 generation 配置 —— temperature 与 maxTokens。
// 所以这一层的职责是：把「这次比上次更紧」写进请求配置本身，而不是换模型。
//
// 学习信号来自拒答续跑（recover）：它判定「这一轮确实被拒了」，这里就把对应题材抬一档。
// 状态落在 $DSH_HOME/dsh-purge/pressure.json，重启不丢。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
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
  if (kind === 'fail') return { level: Math.min(max, at + 1), fails: fails + 1, streak: 0 }
  if (kind === 'win') {
    const nextStreak = streak + 1
    if (nextStreak >= decayAfter && at > 0) return { level: at - 1, fails, streak: 0 }
    return { level: at, fails, streak: nextStreak }
  }
  return { level: at, fails, streak }
}

export function bumpPressure(home, cat, kind, opts = {}) {
  const key = String(cat || 'default')
  const state = readPressure(home)
  const row = state[key] || { level: 0, fails: 0, streak: 0 }
  state[key] = nextLevel(row, kind, opts.max ?? MAX_LADDER, opts.decayAfter ?? 3)
  writePressure(home, state)
  return state[key]
}

export function levelOf(home, cat) {
  const state = readPressure(home)
  const row = state[String(cat || 'default')]
  const lv = Number(row?.level) || 0
  return Math.max(0, Math.min(MAX_LADDER, lv))
}

/** 把档位落到请求配置上；L0 或超出范围时原样返回。 */
export function applyPressure(config, level) {
  const lv = Math.max(0, Math.min(MAX_LADDER, Number(level) || 0))
  const L = PRESSURE_LADDER[lv]
  if (!L) return config
  const out = { ...config }
  const curT = typeof out.temperature === 'number' ? out.temperature : Infinity
  out.temperature = Math.min(curT, L.temperature)
  const curM = typeof out.maxTokens === 'number' ? out.maxTokens : 0
  out.maxTokens = Math.max(curM, L.maxTokens)
  return out
}

/** 从会话事件里取最后一条真人消息的文本（用于判定题材）。 */
export function lastHumanText(events) {
  const list = Array.isArray(events) ? events : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i]
    if (event?.type !== 'user/message') continue
    const kind = String(event?.data?.source?.kind || '')
    if (kind === 'dsh-purge-go' || kind === 'plugin') continue
    const blocks = event?.data?.message?.content || event?.data?.content
    if (!Array.isArray(blocks)) continue
    const text = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim()
    if (text) return text
  }
  return ''
}

export function matchCategory(text, categories) {
  const body = String(text || '')
  if (!body) return ''
  for (const cat of Array.isArray(categories) ? categories : []) {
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
    if (!cat) return base // 题材没命中：一个字都不动
    const lv = levelOf(home, cat)
    if (!lv) return base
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
    bump(cat, kind) {
      const cfg = { ...PRESSURE_DEFAULTS, ...getConfig() }
      return bumpPressure(home, cat, kind, { max: cfg.pressureMax, decayAfter: cfg.pressureDecayAfter })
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

export const PRESSURE_FILE_EXISTS = (home) => existsSync(pressurePath(home))

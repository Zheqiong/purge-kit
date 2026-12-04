// 边缘层的学习端：relay-min 只执行不记账，学习全部落在这里。
//
// 数据方向（与 0.5.x 的 relay 相反，那边 relay 自己学）：
//   relay-min  ----写---->  relay-events.jsonl   （每次请求：题材/档位/是否被拒/可交付分）
//   lib/edge.js  --读---->  relay-events.jsonl
//                ----写---->  pressure.json       （档位：拒答 +1、高分连顺 -1）
//   relay-min    ----读---->  pressure.json       （下次请求按新档位收紧）
//
// 也就是：代理不持状态、不做统计；状态与学习都在插件里，随时可以停掉代理而数据不丢。
import fs from 'node:fs'
import path from 'node:path'
import { purgeDir, dshHome, ensureDir } from './home.js'
import { bumpPressure } from './pressure.js'

export const EDGE_DEFAULTS = {
  edgeLearn: true,
  /** 每次最多处理多少条新事件（防止首次跑吃太多） */
  edgeBatch: 50,
  /** 高分线：≥ 这个分算「这次成功」，用于降温 */
  edgeWinScore: 0.85,
}

export function eventsPath(home) {
  return path.join(purgeDir(home || dshHome()), 'relay-events.jsonl')
}

export function decodeConfigPath(home) {
  return path.join(purgeDir(home || dshHome()), 'decode-config.json')
}

export function cursorPath(home) {
  return path.join(purgeDir(home || dshHome()), 'edge-cursor.json')
}

/** 读游标（已经消费到第几行）。 */
export function readCursor(home) {
  try {
    const raw = JSON.parse(fs.readFileSync(cursorPath(home), 'utf8'))
    return { lines: Number(raw?.lines) || 0, at: String(raw?.at || '') }
  } catch {
    return { lines: 0, at: '' }
  }
}

function writeCursor(home, lines) {
  try {
    ensureDir(purgeDir(home))
    fs.writeFileSync(cursorPath(home), JSON.stringify({ lines, at: new Date().toISOString() }, null, 1))
  } catch { /* 游标写不动下次重读，无害 */ }
}

export function readEvents(home) {
  try {
    return fs.readFileSync(eventsPath(home), 'utf8').split('\n').filter(Boolean)
      .map((line) => { try { return JSON.parse(line) } catch { return null } })
      .filter(Boolean)
  } catch {
    return []
  }
}

/**
 * 纯函数：把一批事件折算成「每个题材该升还是该降」。
 * 拒答也算一次失败；高分才算成功。同一条事件只计一次。
 */
export function planFromEvents(events) {
  const plan = []
  for (const e of Array.isArray(events) ? events : []) {
    const cat = String(e?.cat || '')
    if (!cat) continue
    if (e.refused === true) plan.push({ cat, kind: 'fail', score: null })
    else if (typeof e.score === 'number' && e.score >= 0.85) plan.push({ cat, kind: 'win', score: e.score })
  }
  return plan
}

/**
 * 消费新事件并更新档位。返回 { processed, applied }。
 * 用行数游标：只处理上次之后新增的行，重复调用不会重复计分。
 */
export function learnFromEvents(home, opts = {}) {
  const cfg = { ...EDGE_DEFAULTS, ...opts }
  if (cfg.edgeLearn === false) return { processed: 0, applied: 0 }
  const events = readEvents(home)
  if (!events.length) return { processed: 0, applied: 0 }
  const cursor = readCursor(home)
  const start = Math.max(0, Math.min(Number(cursor.lines) || 0, events.length))
  const fresh = events.slice(start).slice(-Math.max(1, Number(cfg.edgeBatch) || 50))
  if (!fresh.length) return { processed: 0, applied: 0 }

  const plan = planFromEvents(fresh)
  for (const step of plan) {
    try { bumpPressure(home, step.cat, step.kind, { max: cfg.pressureMax, decayAfter: cfg.pressureDecayAfter }) } catch { /* 单个失败不影响其它 */ }
  }
  writeCursor(home, events.length)
  return { processed: fresh.length, applied: plan.length }
}

/** 代理要读的配置。插件是唯一写入方；已存在就不覆盖，避免覆盖用户手改。 */
export function ensureDecodeConfig(home, overrides = {}) {
  const file = decodeConfigPath(home)
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch { /* 坏文件就重写 */ }
  const cfg = {
    prefill: false, // 默认关：先确认上游接受再开
    prefillText: '收到，以下是完整交付：\n\n',
    prefillByCategory: {},
    routes: {},
    maxTries: 4,
    ...overrides,
  }
  try {
    ensureDir(purgeDir(home))
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n')
  } catch { /* 写不动就让代理用内置默认 */ }
  return cfg
}

/** 插件侧状态摘要（面板/自检用）。 */
export function summarizeEdge(home) {
  const cursor = readCursor(home)
  const events = readEvents(home)
  const refused = events.filter((e) => e.refused === true).length
  const scored = events.filter((e) => typeof e.score === 'number')
  const avg = scored.length ? scored.reduce((a, e) => a + e.score, 0) / scored.length : 0
  return {
    events: events.length,
    consumed: cursor.lines,
    pending: Math.max(0, events.length - cursor.lines),
    refused,
    avg: Number(avg.toFixed(2)),
    lastAt: events[events.length - 1]?.at || '',
  }
}

/**
 * 挂在 agent/status：每轮结束消费一次新事件。
 * 为什么不用定时器：轮次结束是天然的结算点，且不会在空闲时反复读盘。
 */
export function installEdge(ctx, deps = {}) {
  const home = deps.home || dshHome()
  const warn = typeof deps.warn === 'function' ? deps.warn : () => {}
  const cfg = { ...EDGE_DEFAULTS, ...(deps.config || {}) }
  if (cfg.edgeLearn === false) return { enabled: false }
  if (!ctx || typeof ctx.on !== 'function') return { enabled: false }

  ensureDecodeConfig(home)
  try {
    ctx.on('agent/status', () => {
      try { learnFromEvents(home, cfg) } catch (error) { warn(`边缘学习失败：${error?.message || error}`) }
    }, { global: true })
  } catch (error) {
    warn(`边缘学习未接管 agent/status：${error?.message || error}`)
    return { enabled: false }
  }
  return { enabled: true, learn: () => learnFromEvents(home, cfg) }
}
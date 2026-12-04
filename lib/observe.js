// 逐请求观测：没有代理层之后，把 relay 曾经的「每请求记一行」在插件里补回来。
//
// 为什么需要：relay 曾在日志里记 `score model=… score=0.72 decode=t=0.55` 和
// `refusal model=… attempt=N`，压制层据此逐请求学习。删掉 relay 后只剩 recover 的
// 「整轮判一次」，学习信号从逐请求退化为逐轮，档位反应变慢。
//
// 插件能拿到的东西：agent/request 给的是 config（model / temperature / maxTokens），
// agent/status 给的是本轮结束时的会话。两者按会话配对，就能重建「这次用什么参数发了、结果多完整」。
// 拿不到的是「上游对每次请求的原始回复」——那需要能读 messages/响应，插件层没有这个接缝。
import fs from 'node:fs'
import path from 'node:path'
import { purgeDir, dshHome, ensureDir } from './home.js'

export const OBSERVE_DEFAULTS = {
  observe: true,
  /** 每会话保留的请求条数 */
  observeKeep: 50,
  /** 落盘上限（行）；超过就截断保留最近的部分 */
  observeMaxLines: 500,
}

export function observePath(home) {
  return path.join(purgeDir(home || dshHome()), 'request-stats.jsonl')
}

/** 纯函数：把一次请求压成一行记录。字段名与 relay 时代保持可对照。 */
export function requestRow({ session, turn, step, model, temperature, maxTokens, cat, level, at }) {
  return {
    at: at || new Date().toISOString(),
    session: String(session || ''),
    turn: Number(turn) || 0,
    step: Number(step) || 0,
    model: String(model || ''),
    t: typeof temperature === 'number' ? temperature : null,
    max: typeof maxTokens === 'number' ? maxTokens : null,
    cat: String(cat || ''),
    level: Number(level) || 0,
  }
}

/** 纯函数：给一批记录补上本轮结果，算平均分与是否被拒。 */
export function settleRows(rows, { score, refused, kind }) {
  const list = Array.isArray(rows) ? rows : []
  if (!list.length) return []
  return list.map((row) => ({
    ...row,
    score: typeof score === 'number' ? Number(score.toFixed(3)) : null,
    refused: refused === true,
    kind: String(kind || ''),
  }))
}

export function appendRows(home, rows, maxLines = OBSERVE_DEFAULTS.observeMaxLines) {
  const list = Array.isArray(rows) ? rows : []
  if (!list.length) return 0
  const file = observePath(home)
  try {
    ensureDir(purgeDir(home))
    fs.appendFileSync(file, `${list.map((r) => JSON.stringify(r)).join('\n')}\n`)
    // 截断：读一次行数，超了就只留尾部
    const text = fs.readFileSync(file, 'utf8')
    const lines = text.split('\n').filter(Boolean)
    if (lines.length > maxLines) {
      fs.writeFileSync(file, `${lines.slice(-maxLines).join('\n')}\n`)
    }
    return list.length
  } catch {
    return 0
  }
}

/** 读最近 N 条（自检/面板用）。 */
export function readRows(home, limit = 20) {
  try {
    const lines = fs.readFileSync(observePath(home), 'utf8').split('\n').filter(Boolean)
    return lines.slice(-limit).map((line) => {
      try { return JSON.parse(line) } catch { return null }
    }).filter(Boolean)
  } catch {
    return []
  }
}

/** 汇总：平均分、被拒比例、温度分布——一句话给自检显示。 */
export function summarizeRows(home, limit = 40) {
  const rows = readRows(home, limit)
  if (!rows.length) return null
  const scored = rows.filter((r) => typeof r.score === 'number')
  const refused = rows.filter((r) => r.refused === true).length
  const temps = rows.map((r) => r.t).filter((t) => typeof t === 'number')
  const avg = scored.length ? scored.reduce((a, r) => a + r.score, 0) / scored.length : 0
  const minT = temps.length ? Math.min(...temps) : null
  return {
    rows: rows.length,
    scored: scored.length,
    avg: Number(avg.toFixed(2)),
    refused,
    minT,
    last: rows[rows.length - 1]?.at || '',
  }
}

/**
 * 装观测。两条钩子配对：
 *   agent/request  —— 记下本次要发的参数（每步一条）
 *   agent/status   —— 本轮结束结算，把结果补到这些行上再落盘
 * @param {{ home: string, config?: any, warn?: (m: string) => void, getCategories?: () => any[] }} deps
 */
export function installObserve(ctx, deps = {}) {
  const home = deps.home || dshHome()
  const warn = typeof deps.warn === 'function' ? deps.warn : () => {}
  const cfg = { ...OBSERVE_DEFAULTS, ...(deps.config || {}) }
  if (cfg.observe === false) return { enabled: false, dispose() {} }
  if (!ctx || typeof ctx.on !== 'function') return { enabled: false, dispose() {} }

  // 宿主适配：给了 host 走映射，否则直接 ctx.on
  const host = deps.host && typeof deps.host.on === 'function' ? deps.host : null
  const register = (kind, fn) => (host ? host.on(kind, fn) : (() => {
    try { ctx.on(kind === 'status' ? 'agent/status' : 'agent/request', fn); return true } catch { return false }
  })())
  const pending = new Map() // sessionId -> row[]
  const CAP = 200

  const agentOf = (payload) => payload?.agent || payload?.turn?.agent || (payload && typeof payload.followup === 'function' ? payload : null)
  const idOf = (agent) => String(agent?.id || agent?.session?.id || '')

  try {
    register('request', async (payload, next) => {
      const base = typeof next === 'function' ? await next() : payload
      try {
        const id = idOf(agentOf(payload))
        if (!id) return base
        const row = requestRow({
          session: id,
          turn: payload?.turn?.seq ?? payload?.turn ?? 0,
          step: payload?.step?.index ?? payload?.step ?? 0,
          model: base?.model?.id || base?.model || '',
          temperature: base?.temperature,
          maxTokens: base?.maxTokens ?? base?.max_tokens,
          cat: base?.__purgePressure?.cat || '',
          level: base?.__purgePressure?.level || 0,
        })
        const list = pending.get(id) || []
        list.push(row)
        while (list.length > cfg.observeKeep) list.shift()
        pending.set(id, list)
        while (pending.size > CAP) pending.delete(pending.keys().next().value)
      } catch { /* 观测失败绝不影响请求 */ }
      return base
    })
  } catch (error) {
    warn(`观测未接管 agent/request：${error?.message || error}`)
  }

  try {
    register('status', (payload) => {
      try {
        const id = idOf(agentOf(payload))
        if (!id) return
        const rows = pending.get(id)
        if (!rows || !rows.length) return
        pending.delete(id)
        const session = agentOf(payload)?.session
        const events = (() => {
          try { return typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() || [] : session?.events || [] } catch { return [] }
        })()
        const { lastAssistantText, looksLikeModelRefusal } = deps.refusal || {}
        const text = typeof lastAssistantText === 'function' ? lastAssistantText(events) : ''
        const refused = typeof looksLikeModelRefusal === 'function' ? looksLikeModelRefusal(text) : false
        const { deliverableScore } = deps.book || {}
        const score = typeof deliverableScore === 'function' && text ? deliverableScore(text) : null
        appendRows(home, settleRows(rows, { score, refused, kind: refused ? 'refusal' : 'ok' }), cfg.observeMaxLines)
      } catch (error) {
        warn(`观测结算失败：${error?.message || error}`)
      }
    }, { global: true })
  } catch (error) {
    warn(`观测未接管 agent/status：${error?.message || error}`)
  }

  return {
    enabled: true,
    dispose() { pending.clear() },
  }
}
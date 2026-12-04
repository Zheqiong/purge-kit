/**
 * playbook.js — 工作流复用的插件侧（学习与结算都在这里）
 *
 * 与 relay 的分工：
 *   · 本模块：判定「这一轮算不算交付成」、「该记什么」，写入 playbook.json
 *   · relay：只在请求上按 playbook.json 执行预填/采样，不做任何学习
 *
 * 挂两层钩子：
 *   · agent/request（waterfall）—— 记下本步用的模型，并给该会话缓存「模板候选」
 *   · agent/status（global）—— 每轮结束结算一次，达标就固化，不达标就记 miss
 */
import { readBook, writeBook, findEntry, recordEntry, missEntry, deliverableScore, skeletonOf, summarizeBook, BOOK_DEFAULTS } from './book.mjs'
import { lastHumanText, matchCategory } from './pressure.js'

function agentOf(payload) {
  return payload?.agent || payload?.turn?.agent || (payload && typeof payload.followup === 'function' ? payload : null)
}
function idOf(agent) {
  return String(agent?.id || agent?.session?.id || '')
}
function eventsOf(agent) {
  try {
    const s = agent?.session
    return typeof s?.snapshotEvents === 'function' ? s.snapshotEvents() || [] : s?.events || []
  } catch {
    return []
  }
}
// 取最后一条 assistant 的正文（兼容 content 为数组的形态）
function lastAssistantText(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i] || {}
    if (e.role !== 'assistant' && e.type !== 'assistant') continue
    const c = e.content ?? e.text ?? e.message?.content
    if (typeof c === 'string' && c.trim()) return c
    if (Array.isArray(c)) {
      const t = c.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('')
      if (t.trim()) return t
    }
  }
  return ''
}

export function installPlaybook(ctx, options = {}) {
  if (!ctx || typeof ctx.on !== 'function') return null
  const home = String(options.home || '')
  const warn = typeof options.warn === 'function' ? options.warn : () => {}
  const getConfig = typeof options.getConfig === 'function' ? options.getConfig : () => BOOK_DEFAULTS
  const getCategories = typeof options.getCategories === 'function' ? options.getCategories : () => []
  const bySession = new Map() // id -> { cat, text }
  const CAP = 200

  const cfg = () => ({ ...BOOK_DEFAULTS, ...getConfig() })

  function remember(agent, model) {
    const id = idOf(agent)
    if (!id) return null
    const text = lastHumanText(eventsOf(agent))
    const cat = matchCategory(text, getCategories())
    if (!cat) return null
    const row = { cat, text, model: String(model || '') }
    bySession.set(id, row)
    while (bySession.size > CAP) bySession.delete(bySession.keys().next().value)
    return row
  }

  // 请求期：顺手记下模型（结算时要用）
  try {
    ctx.on('agent/request', async (payload, next) => {
      const base = typeof next === 'function' ? await next() : payload
      try {
        const model = base && (base.model?.id || base.model || base.selection?.model)
        remember(agentOf(payload), typeof model === 'string' ? model : model?.id)
      } catch { /* 记账失败不影响请求 */ }
      return base
    })
  } catch {
    /* 没有该钩子时退化为只在状态期结算 */
  }

  // 结算期：达标固化、不达标记 miss
  try {
    ctx.on('agent/status', (payload) => {
      const agent = agentOf(payload)
      const id = idOf(agent)
      if (!id) return
      const row = bySession.get(id) || remember(agent, '')
      if (!row) return
      const text = lastAssistantText(eventsOf(agent))
      if (!text) return
      const score = deliverableScore(text)
      const c = cfg()
      if (c.enabled === false) return
      try {
        const db = readBook(home)
        if (score >= Number(c.minScore ?? BOOK_DEFAULTS.minScore)) {
          recordEntry(db, row.cat, row.text, {
            model: row.model,
            level: 0,
            score,
            skeleton: skeletonOf(text),
          }, c)
          writeBook(home, db)
          row.done = true
        } else if (row.done !== true) {
          // 同一任务只记一次 miss，避免长会话反复扣分
          const hit = findEntry(db, row.cat, row.text, c)
          if (hit) { missEntry(db, hit.id); writeBook(home, db); row.done = true }
        }
      } catch (error) {
        warn(`工作流结算失败：${error?.message || error}`)
      }
    }, { global: true })
  } catch {
    warn('工作流复用未接管 agent/status')
  }

  return {
    match(cat, text) {
      try { return findEntry(readBook(home), cat, text, cfg()) } catch { return null }
    },
    stats() {
      try { return summarizeBook(readBook(home)) } catch { return { total: 0, hits: 0, miss: 0, saved: 0, rows: [], top: [] } }
    },
    dispose() { bySession.clear() },
  }
}
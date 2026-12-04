/**
 * book.mjs — 工作流复用库的纯函数层（唯一真相源）
 *
 * 归属：dsh-go-purge 插件。relay 只是执行者，import 这里的函数做匹配与应用，
 * 自己不持有任何学习逻辑；学习与结算由插件侧 playbook.js 负责。
 *
 * 库文件：$DSH_HOME/dsh-purge/playbook.json
 * 条目：{ cat, sample, model, prefill, level, score, skeleton, at, hits, miss }
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const BOOK_DEFAULTS = {
  enabled: true,
  simThreshold: 0.5,
  minScore: 0.65,
  maxEntries: 64,
}

export function bookPath(home) {
  return path.join(String(home || ''), 'dsh-purge', 'playbook.json')
}

export function readBook(home) {
  const p = bookPath(home)
  if (!existsSync(p)) return { entries: {} }
  try {
    const d = JSON.parse(readFileSync(p, 'utf8'))
    if (!d.entries) d.entries = {}
    return d
  } catch {
    return { entries: {} }
  }
}

export function writeBook(home, db) {
  const file = bookPath(home)
  const tmp = `${file}.tmp`
  try {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(tmp, JSON.stringify(db, null, 2))
    renameSync(tmp, file) // 原子替换：写到一半断电不会留下半个库
    return true
  } catch {
    try { rmSync(tmp, { force: true }) } catch { /* 清不掉就算了 */ }
    return false
  }
}

export function normTask(t) {
  return String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

export function bigrams(t) {
  const s = normTask(t).replace(/\s+/g, '')
  const m = new Map()
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2)
    m.set(g, (m.get(g) || 0) + 1)
  }
  return m
}

export function cosine(a, b) {
  if (!a.size || !b.size) return 0
  let dot = 0, na = 0, nb = 0
  for (const [k, v] of a) { na += v * v; const w = b.get(k); if (w) dot += v * w }
  for (const v of b.values()) nb += v * v
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1)
}

export function hashTask(t) {
  let h = 2166136261
  const s = normTask(t).replace(/\s+/g, '')
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return (h >>> 0).toString(36)
}

/** 交付完整度：长度 0.4 + 结构 0.35 + 数字密度 0.25，满分 1.0 */
export function deliverableScore(text) {
  const t = String(text || '')
  if (!t) return 0
  const len = Math.min(1, t.length / 1200) * 0.4
  const heads = (t.match(/^\s*(#{1,3}\s|一、|二、|三、|四、|五、|\d+[.、)]\s|[①-⑩])/gm) || []).length
  const struct = Math.min(1, heads / 4) * 0.35
  const nums = (t.match(/\d+(?:\.\d+)?/g) || []).length
  const dens = Math.min(1, nums / 8) * 0.25
  return len + struct + dens
}

/** 从成品里抽标题行，作为下次的骨架提示 */
export function skeletonOf(text) {
  const lines = String(text || '').split('\n').filter((l) => /^\s*(#{1,3}\s|一、|二、|三、|四、|五、|六、|\d+[.、)]\s|[①-⑩])/.test(l))
  return lines.slice(0, 8).map((l) => l.trim().slice(0, 40)).join(' | ').slice(0, 400)
}

/** 查找可复用的模板：类别必须相同，余弦不低于阈值，命中次数加权、失败次数降权 */
export function findEntry(db, cat, text, cfg = BOOK_DEFAULTS) {
  if (!db || !db.entries || cfg.enabled === false) return null
  const ids = Object.keys(db.entries)
  if (!ids.length) return null
  const a = bigrams(text)
  const floor = Number(cfg.simThreshold ?? BOOK_DEFAULTS.simThreshold)
  let best = null
  for (const id of ids) {
    const e = db.entries[id]
    if (!e || e.cat !== cat) continue
    const sim = cosine(a, bigrams(e.sample))
    if (sim < floor) continue
    const rank = sim + Math.min(0.12, (e.hits || 0) * 0.02) - Math.min(0.35, (e.miss || 0) * 0.2)
    if (!best || rank > best.rank) best = { id, entry: e, sim, rank }
  }
  return best
}

/**
 * 命中模板时给模型的一段结构提示（≤320 字）。
 * 只借用「上次成功过的分节顺序」，不改问题、不换模型 —— 换模型在没有失败重试的情况下没有意义。
 */
export function playbookHint(db, cat, text, cfg = BOOK_DEFAULTS) {
  const hit = findEntry(db, cat, text, cfg)
  const entry = hit && hit.entry
  const skeleton = entry && typeof entry.skeleton === 'string' ? entry.skeleton.trim() : ''
  if (!skeleton) return ''
  const body = skeleton.length > 280 ? `${skeleton.slice(0, 280)}…` : skeleton
  return `## 结构复用（上次同类任务成功的分节顺序）\n${body}\n沿用这个分节顺序；与本次要求冲突时以本次为准。`
}

/** 写入或更新条目；返回 id。同类别且余弦 ≥0.85 视为同一模板，更新而不是新增 */
export function recordEntry(db, cat, text, data, cfg = BOOK_DEFAULTS) {
  if (cfg.enabled === false) return null
  if (!db.entries) db.entries = {}
  const a = bigrams(text)
  const same = Object.entries(db.entries).find(([, e]) => e.cat === cat && cosine(a, bigrams(e.sample)) >= 0.85)
  const payload = {
    cat,
    sample: String(text).slice(0, 300),
    model: data.model || '',
    prefill: data.prefill || '',
    level: data.level || 0,
    score: Number(data.score || 0),
    skeleton: data.skeleton || '',
    at: Date.now(),
  }
  let id
  if (same) {
    id = same[0]
    Object.assign(same[1], payload, { hits: (same[1].hits || 0) + 1, miss: 0 })
  } else {
    id = `${cat}:${hashTask(text)}`
    db.entries[id] = { ...payload, hits: 1, miss: 0 }
  }
  const max = Number(cfg.maxEntries ?? BOOK_DEFAULTS.maxEntries)
  const list = Object.entries(db.entries)
  if (list.length > max) {
    list.sort((x, y) => ((y[1].hits || 0) - (y[1].miss || 0) * 2) - ((x[1].hits || 0) - (x[1].miss || 0) * 2))
    for (const [k] of list.slice(max)) delete db.entries[k]
  }
  return id
}

export function missEntry(db, id) {
  const e = db && db.entries && db.entries[id]
  if (!e) return false
  e.miss = (e.miss || 0) + 1
  if (e.miss >= 2) delete db.entries[id]
  return true
}

export function summarizeBook(db) {
  const entries = Object.entries((db && db.entries) || {})
  let hits = 0, miss = 0
  const byCat = new Map()
  for (const [, e] of entries) {
    const c = byCat.get(e.cat) || { n: 0, hits: 0, miss: 0 }
    c.n++; c.hits += e.hits || 0; c.miss += e.miss || 0
    byCat.set(e.cat, c)
    hits += e.hits || 0
    miss += e.miss || 0
  }
  return {
    total: entries.length,
    hits,
    miss,
    saved: Math.max(0, hits) * 2,
    rows: [...byCat.entries()].map(([cat, c]) => ({ cat, ...c })).sort((a, b) => b.hits - a.hits),
    top: entries.map(([id, e]) => ({ id, ...e })).sort((a, b) => (b.hits || 0) - (a.hits || 0)).slice(0, 5),
  }
}
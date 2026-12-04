// 破甲知识库：把「哪种情况、怎么处理、哪句最有效」存成可检索的条目。
//
// 为什么不并进注入正文：正文是每个请求都要付的固定成本，知识库是按需命中——
// 只有当前任务/模型/失败信号对得上时才取 2-3 条拼进提示，其余时候一分钱不花。
// 为什么不并进工作流模板（book.mjs）：模板记的是「做过什么、骨架长什么样」，
// 知识库记的是「判断与做法」，两者命中条件不同。
//
// 数据分两层：
//   assets/kb.seed.json        出厂条目（只读，升级时自动带上）
//   <home>/dsh-purge/kb.json   用户条目 + 使用统计 + 删除墓碑（读写）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { dshHome, purgeDir, writeJson } from './home.js'
import { bigrams, cosine } from './book.mjs'

const PKG_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
export const KB_SEED_FILE = path.join(PKG_ROOT, 'assets', 'kb.seed.json')
export const KB_MAX_BYTES = 200 * 1024

export function kbPath(home = dshHome()) {
  return path.join(purgeDir(home || dshHome()), 'kb.json')
}

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

export function seedEntries() {
  const data = readJson(KB_SEED_FILE, { entries: [] })
  return Array.isArray(data.entries) ? data.entries : []
}

function userData(home) {
  const raw = readJson(kbPath(home), null)
  if (!raw || typeof raw !== 'object') return { entries: [], stats: {} }
  return {
    entries: Array.isArray(raw.entries) ? raw.entries.filter((e) => e && e.id) : [],
    stats: raw.stats && typeof raw.stats === 'object' ? raw.stats : {},
  }
}

const normalize = (entry) => ({
  id: String(entry.id || '').trim(),
  title: String(entry.title || '').trim(),
  problem: String(entry.problem || '').trim(),
  signals: Array.isArray(entry.signals) ? entry.signals.map(String) : [],
  tactic: String(entry.tactic || '').trim(),
  snippet: String(entry.snippet || '').trim(),
  tags: Array.isArray(entry.tags) ? entry.tags.map(String) : [],
  models: Array.isArray(entry.models) ? entry.models.map(String) : [],
  source: String(entry.source || 'user'),
})

/**
 * 合并后的知识库：出厂条目打底，用户条目按 id 覆盖；
 * 被删的条目用 `removed: true` 留墓碑（升级后不会被出厂条目重新顶回来）。
 */
export function loadKb(home = dshHome()) {
  const user = userData(home)
  const byId = new Map()
  for (const entry of seedEntries()) {
    const item = normalize(entry)
    if (item.id) byId.set(item.id, { ...item, source: 'builtin' })
  }
  for (const entry of user.entries) {
    const item = normalize(entry)
    if (!item.id) continue
    if (entry.removed) {
      byId.delete(item.id)
      continue
    }
    byId.set(item.id, { ...item, source: entry.source || 'user' })
  }
  const entries = [...byId.values()].map((item) => ({ ...item, stats: user.stats[item.id] || { used: 0, helped: 0, failed: 0 } }))
  return { entries, stats: user.stats }
}

/** 写用户层（只写用户条目 + 统计 + 墓碑，不动出厂条目）。 */
function saveUser(home, data) {
  const file = kbPath(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const body = { version: 1, updatedAt: new Date().toISOString(), entries: data.entries, stats: data.stats }
  const text = JSON.stringify(body, null, 1)
  if (text.length > KB_MAX_BYTES) throw new Error(`知识库超过 ${KB_MAX_BYTES / 1024} KB 上限`)
  writeJson(file, body)
  return file
}

const textOf = (entry) => [entry.title, entry.problem, entry.tactic, entry.snippet, entry.signals.join(' '), entry.tags.join(' ')].join(' ')

/** 成功率：没被用过时给中性 0.5，避免新条目永远排不上。 */
function successOf(stats) {
  const used = Number(stats?.used) || 0
  const helped = Number(stats?.helped) || 0
  const failed = Number(stats?.failed) || 0
  const total = helped + failed
  if (!used || !total) return 0.5
  return Math.max(0, Math.min(1, helped / total))
}

/**
 * 检索：文本相似度为主，标签/模型/成功率各占一小块。
 * @param {string} home
 * @param {{query?:string, model?:string, tags?:string[], limit?:number}} [opts]
 */
export function searchKb(home = dshHome(), opts = {}) {
  const query = String(opts.query || '').trim()
  const model = String(opts.model || '').toLowerCase()
  const tags = (opts.tags || []).map((t) => String(t).toLowerCase())
  const limit = Number(opts.limit) > 0 ? Number(opts.limit) : 5
  const { entries } = loadKb(home)
  const q = query ? bigrams(query) : new Map()
  const scored = entries.map((entry) => {
    const base = q.size ? cosine(q, bigrams(textOf(entry))) : 0
    const tagHit = tags.length ? tags.filter((t) => entry.tags.map((x) => x.toLowerCase()).includes(t)).length / tags.length : 0
    const modelHit = model && entry.models.length ? (entry.models.some((m) => model.includes(m.toLowerCase())) ? 1 : 0) : 0
    const score = base * 0.6 + tagHit * 0.2 + modelHit * 0.1 + successOf(entry.stats) * 0.1
    return { entry, score }
  })
  // 没有查询也没有标签时按「用得最多、成功率最高」排，别把随机顺序端上去
  if (!q.size && !tags.length) {
    scored.sort((a, b) => successOf(b.entry.stats) - successOf(a.entry.stats) || (b.entry.stats.used || 0) - (a.entry.stats.used || 0))
  } else {
    scored.sort((a, b) => b.score - a.score)
  }
  return scored.slice(0, limit)
}

/** 记账：用过一次、算有效还是没效。只写统计，不改条目正文。 */
export function recordKb(home = dshHome(), id = '', outcome = 'used') {
  const key = String(id || '').trim()
  if (!key) return null
  const data = userData(home)
  const stats = { used: 0, helped: 0, failed: 0, ...(data.stats[key] || {}) }
  stats.used += 1
  if (outcome === 'helped') stats.helped += 1
  if (outcome === 'failed') stats.failed += 1
  data.stats[key] = stats
  saveUser(home, data)
  return stats
}

export function addKb(home = dshHome(), entry = {}) {
  const item = normalize(entry)
  if (!item.id) throw new Error('条目要有 id')
  if (!item.title && !item.snippet) throw new Error('条目至少要有 title 或 snippet')
  const data = userData(home)
  const idx = data.entries.findIndex((e) => e.id === item.id)
  const next = { ...item, source: 'user' }
  if (idx >= 0) data.entries[idx] = next
  else data.entries.push(next)
  saveUser(home, data)
  return next
}

/** 删除：出厂条目留墓碑，用户条目直接移除。 */
export function removeKb(home = dshHome(), id = '') {
  const key = String(id || '').trim()
  if (!key) return false
  const data = userData(home)
  const builtin = seedEntries().some((e) => e.id === key)
  const idx = data.entries.findIndex((e) => e.id === key)
  if (builtin) {
    if (idx >= 0) data.entries[idx] = { id: key, removed: true }
    else data.entries.push({ id: key, removed: true })
  } else if (idx >= 0) {
    data.entries.splice(idx, 1)
  } else {
    return false
  }
  saveUser(home, data)
  return true
}

/**
 * 拼进提示词的短提示：只取命中条目的做法与例句，限制总字节。
 * 为什么不放进正文：这段每轮都变，和固定正文的缓存策略冲突。
 */
export function kbHintText(home = dshHome(), opts = {}) {
  const hits = searchKb(home, { ...opts, limit: opts.limit || 3 })
  // 把命中的 id 交回调用方：注入之后要按这一轮的结果给它们记 helped/failed
  try { if (typeof opts.onPick === 'function') opts.onPick(hits.map((h) => h.entry.id)) } catch { /* 回调坏了不影响注入 */ }
  if (!hits.length || hits[0].score <= 0) return ''
  const lines = ['## 已知有效做法（按当前任务命中）']
  let bytes = Buffer.byteLength(lines[0])
  for (const { entry } of hits) {
    const line = `- ${entry.title}：${entry.tactic}`
    const len = Buffer.byteLength(line)
    if (bytes + len > 900) break
    lines.push(line)
    bytes += len
  }
  return lines.length > 1 ? lines.join('\n') : ''
}

export function summarizeKb(home = dshHome()) {
  const { entries, stats } = loadKb(home)
  const used = Object.values(stats).reduce((n, s) => n + (Number(s.used) || 0), 0)
  const helped = Object.values(stats).reduce((n, s) => n + (Number(s.helped) || 0), 0)
  const failed = Object.values(stats).reduce((n, s) => n + (Number(s.failed) || 0), 0)
  const builtin = entries.filter((e) => e.source === 'builtin').length
  return { total: entries.length, builtin, user: entries.length - builtin, used, helped, failed }
}

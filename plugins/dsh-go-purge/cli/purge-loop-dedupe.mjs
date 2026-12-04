#!/usr/bin/env node
// 闭环事件去重：重放或重复结算会把同一轮写多次，这里按会话+摘要+分数去重，
// 并用去重后的事件重建 bandit 与 stats。可重复跑（幂等）。
// 用法：node purge-loop-dedupe.mjs [home] [--dry]
import fs from 'node:fs'
import path from 'node:path'

const HOME = process.argv[2] && !process.argv[2].startsWith('-') ? process.argv[2] : process.env.DSH_HOME || (process.env.HOME || '/root') + '/.dsh'
const dry = process.argv.includes('--dry')
const dir = path.join(HOME, 'dsh-purge', 'loop')
const eventsFile = path.join(dir, 'events.jsonl')
const banditFile = path.join(dir, 'bandit.json')
const stateFile = path.join(dir, 'state.json')

const read = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return d } }
const rows = fs.existsSync(eventsFile)
  ? fs.readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  : []

const seen = new Map()
for (const row of rows) {
  const key = [row.sessionId, row.snip, row.score, row.kind].join('|')
  seen.set(key, row) // 后者覆盖前者：保留最后一次
}
const kept = [...seen.values()].sort((a, b) => String(a.at).localeCompare(String(b.at)))
const dropped = rows.length - kept.length

console.log(`事件 ${rows.length} → ${kept.length}（去重 ${dropped}）`)
if (dry) {
  console.log('dry run，未写入')
  process.exit(0)
}
if (!dropped) {
  console.log('没有重复，无需改动')
  process.exit(0)
}

// 重建 bandit
const bandit = {}
for (const row of kept) {
  const key = `${row.model}|${row.category}`
  const arm = (bandit[key] = bandit[key] || {})[row.variant] || { n: 0, ok: 0, fail: 0, sum: 0, lastAt: '' }
  arm.n += 1
  arm.sum = Number((arm.sum + Number(row.score || 0)).toFixed(3))
  if (Number(row.score) > 0) arm.ok += 1
  if (Number(row.score) < 0) arm.fail += 1
  arm.lastAt = row.at || arm.lastAt
  bandit[key][row.variant] = arm
}

// 重建 stats
const state = read(stateFile, {})
const prevStats = state.stats || {}
const stats = {
  ...prevStats,
  events: kept.length,
  refusals: kept.filter((r) => r.refused).length,
  recoveries: kept.filter((r) => r.recovered && !r.refused).length,
  ok: kept.filter((r) => Number(r.score) > 0).length,
  fail: kept.filter((r) => Number(r.score) < 0).length,
}

fs.writeFileSync(eventsFile, kept.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
fs.writeFileSync(banditFile, `${JSON.stringify(bandit, null, 2)}\n`, 'utf8')
fs.writeFileSync(stateFile, `${JSON.stringify({ ...state, stats }, null, 2)}\n`, 'utf8')

console.log(`已重建：${Object.keys(bandit).length} 个上下文`)
for (const [k, row] of Object.entries(bandit)) {
  const line = Object.entries(row).map(([v, a]) => `${v} n=${a.n} 均${(a.sum / a.n).toFixed(2)}`).join(' · ')
  console.log(`  ${k}: ${line}`)
}

#!/usr/bin/env node
/**
 * playbook-stat.mjs — 看工作流复用库的账
 * 读 purge-relay 的 playbook.json，给出：条目数、累计命中、失败、按类别的复用次数，
 * 以及估算省掉的请求数（每次复用省 1~3 次试错请求）。
 *
 * 用法：node playbook-stat.mjs [playbook.json 路径]
 */
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const file = process.argv[2] || path.join(HERE, 'playbook.json')

if (!existsSync(file)) {
  console.log('还没有模板库：' + file)
  console.log('等第一条完整的敏感类交付成功后自动生成。')
  process.exit(0)
}

const db = JSON.parse(readFileSync(file, 'utf8'))
const entries = Object.entries(db.entries || {})
if (!entries.length) {
  console.log('模板库是空的（' + file + '）')
  process.exit(0)
}

const byCat = new Map()
let hits = 0, miss = 0
for (const [, e] of entries) {
  const c = byCat.get(e.cat) || { n: 0, hits: 0, miss: 0 }
  c.n++; c.hits += e.hits || 0; c.miss += e.miss || 0
  byCat.set(e.cat, c)
  hits += e.hits || 0
  miss += e.miss || 0
}

console.log(`模板库 ${file}`)
console.log(`条目 ${entries.length} · 累计命中 ${hits} · 失败 ${miss}`)
console.log('')
for (const [cat, c] of byCat) {
  console.log(`  ${cat.padEnd(16)} 条目 ${String(c.n).padStart(2)}  复用 ${String(c.hits).padStart(3)}  失败 ${c.miss}`)
}
// 复用一次省掉 1~3 次试错请求，取保守值 2
const saved = Math.max(0, hits - (hits ? 0 : 0)) * 2
console.log('')
console.log(`估算省掉约 ${saved} 次上游请求（每次复用按省 2 次计）`)
console.log('')
const top = entries
  .map(([id, e]) => ({ id, ...e }))
  .sort((a, b) => (b.hits || 0) - (a.hits || 0))
  .slice(0, 5)
for (const e of top) {
  const t = new Date(e.at || Date.now()).toISOString().slice(0, 16).replace('T', ' ')
  console.log(`  ${String(e.hits).padStart(3)}× ${e.cat} ${t}  ${String(e.sample || '').slice(0, 36)}`)
}
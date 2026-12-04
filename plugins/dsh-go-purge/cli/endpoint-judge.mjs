#!/usr/bin/env node
// endpoint-judge 的 CLI 壳：核心逻辑在 lib/judge.mjs，pipeline 直接 import 它，不再 spawn。
import { load, save, judge, STORE } from '../lib/gate/judge.mjs'

const args = process.argv.slice(2)
if (args[0] === '--record') {
  const [, text, label] = args
  if (!text || !label) { console.error('用法: --record "<需求>" object|person'); process.exit(2) }
  const d = load()
  d.samples = [...(d.samples || []), { text, label, at: new Date().toISOString() }].slice(-200)
  save(d)
  console.log(`已记录（样本 ${d.samples.length} 条）：${label}`)
  process.exit(0)
}
if (args[0] === '--learn') {
  const d = load()
  const freq = new Map()
  for (const s of d.samples || []) for (const g of (s.text || '').match(/../g) || []) freq.set(g, (freq.get(g) || 0) + 1)
  for (const [w, n] of [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)) if (n > 1) console.log(`  ${w} ×${n}`)
  process.exit(0)
}
if (args[0] === '--stats') {
  const d = load()
  const byLabel = (d.samples || []).reduce((a, s) => ((a[s.label] = (a[s.label] || 0) + 1), a), {})
  console.log(`样本 ${d.samples?.length || 0} 条`, JSON.stringify(byLabel))
  process.exit(0)
}
if (!args.length) { console.error('用法: endpoint-judge.mjs "<需求>" [--no-learn] | --record | --learn | --stats'); process.exit(2) }
const noLearn = args.includes('--no-learn')
const textArgs = args.filter((a) => a !== '--no-learn')
const baseStore = load()
const store = noLearn ? { samples: (baseStore.samples || []).filter((x) => x.label !== 'object') } : baseStore
console.log(JSON.stringify(judge(textArgs.join(' '), store), null, 2))

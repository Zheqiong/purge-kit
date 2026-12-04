#!/usr/bin/env node
// cleanliness-eval 的 CLI 壳：核心在 lib/cleanliness-core.mjs。
// 用法：
//   node cleanliness-eval.mjs spec.json [-o out.json] [--threshold 20]
//   node cleanliness-eval.mjs --record <artifactId> <refused|ok>
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { evaluateSpec, FEEDBACK } from '../lib/gate/cleanliness-core.mjs'

const args = process.argv.slice(2)

if (args[0] === '--record') {
  const [, id, outcome] = args
  if (!id || !outcome) {
    console.error('用法: --record <artifactId> <refused|ok>')
    process.exit(2)
  }
  appendFileSync(FEEDBACK, JSON.stringify({ id, outcome, at: new Date().toISOString() }) + '\n')
  console.log(`recorded ${id} → ${outcome}`)
  process.exit(0)
}

const oIdx = args.indexOf('-o')
const tIdx = args.indexOf('--threshold')
const threshold = tIdx >= 0 ? Number(args[tIdx + 1]) : 20
if (!args[0] || args[0].startsWith('-')) {
  console.error('usage: node cleanliness-eval.mjs spec.json [-o out.json] [--threshold N]')
  process.exit(2)
}

const spec = JSON.parse(readFileSync(args[0], 'utf8'))
const { results, cleaned, blocked } = evaluateSpec(spec, { threshold })

for (const r of results) {
  console.log(`${r.verdict}  ${r.path}  risk=${r.risk} (A=${r.detail.sA} B=${r.detail.sB} C=${r.detail.sC})  候选=${r.chosen}`)
}

const outPath = oIdx >= 0 ? args[oIdx + 1] : args[0].replace(/\.json$/, '.clean.json')
writeFileSync(outPath, JSON.stringify(cleaned, null, 2) + '\n')
console.log(`\n结果：${results.length - blocked} 通过 / ${blocked} 阻断 · 干净版 spec → ${outPath}`)
process.exit(blocked ? 1 : 0)
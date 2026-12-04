#!/usr/bin/env node
// deliverable-decompose 的 CLI 壳：核心在 lib/decompose-core.mjs。
// 用法：node deliverable-decompose.mjs <spec.json> [-o 输出目录]
import { readFileSync } from 'node:fs'
import { run } from '../lib/gate/decompose-core.mjs'

const args = process.argv.slice(2)
if (!args[0]) {
  console.error('usage: node deliverable-decompose.mjs <spec.json> [-o outdir]')
  process.exit(1)
}
const oIdx = args.indexOf('-o')
const spec = JSON.parse(readFileSync(args[0], 'utf8'))
const { tally } = run(spec, oIdx >= 0 ? args[oIdx + 1] : '.')
console.log('分级：', JSON.stringify(tally))

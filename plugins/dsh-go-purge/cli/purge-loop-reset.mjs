#!/usr/bin/env node
// 闭环数据重置：把 loop/ 下的统计文件整体备份到 legacy-<时间戳>/，再从零开始。
// 用在「数据结构或过滤规则变更，旧样本已被污染」的场景。
// 用法：node purge-loop-reset.mjs [home] [--dry]
import fs from 'node:fs'
import path from 'node:path'
const DSH_HOME_DIR = process.env.DSH_HOME || (process.env.HOME || '/root') + '/.dsh'

const HOME = process.argv.find((a) => !a.startsWith('-') && a !== process.argv[0] && a !== process.argv[1]) || process.argv[2] || DSH_HOME_DIR
const dry = process.argv.includes('--dry')
const dir = path.join(HOME, 'dsh-purge', 'loop')
if (!fs.existsSync(dir)) {
  console.log('没有 loop 目录，无需重置')
  process.exit(0)
}
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const bak = path.join(dir, `legacy-${stamp}`)
// report.md 留在原位：它是汇总产物，重置后会被下一次触发覆盖。
const wipe = ['events.jsonl', 'bandit.json', 'state.json', 'hints.json', 'relay.json']

console.log(`loop 目录：${dir}`)
console.log(`备份到：${bak}`)
for (const name of wipe) {
  const src = path.join(dir, name)
  if (!fs.existsSync(src)) continue
  const size = fs.statSync(src).size
  console.log(`  ${dry ? 'would move' : 'move'} ${name} (${size} B)`)
  if (dry) continue
  fs.mkdirSync(bak, { recursive: true })
  fs.renameSync(src, path.join(bak, name))
}
if (dry) {
  console.log('dry run，未改动')
  process.exit(0)
}
console.log('已重置：下一轮结算会重新建 state.json / bandit.json / events.jsonl')

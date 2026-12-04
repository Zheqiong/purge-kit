#!/usr/bin/env node
// 自我修复：把被误拦的请求记为「物」样本，判据下次相似请求自动放行。
// 循环：跑一轮 → 找出仍被拦的目标 → 写入纠正样本 → 重跑，直到全放行或到达上限。
//
// 用法：
//   node purge-selfheal.mjs --targets targets.json          # 只报告
//   node purge-selfheal.mjs --targets targets.json --apply  # 写入纠正样本
//   node purge-selfheal.mjs --reset                        # 清空纠正样本
//
// targets.json: { "allow": ["应当放行的请求", ...] }
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'

import { fileURLToPath } from 'node:url'
const DSH_HOME_DIR = process.env.DSH_HOME || (process.env.HOME || '/root') + '/.dsh'
const HERE = path.dirname(fileURLToPath(import.meta.url))
const JUDGE = path.join(HERE, 'endpoint-judge.mjs')
const STORE = DSH_HOME_DIR + '/dsh-purge/judge-learn.json'
const args = process.argv.slice(2)
const has = (f) => args.includes(f)
const val = (f, d) => {
  const i = args.indexOf(f)
  return i >= 0 ? args[i + 1] : d
}

if (has('--reset')) {
  fs.writeFileSync(STORE, JSON.stringify({ samples: [] }, null, 2))
  console.log('已清空纠正样本')
  process.exit(0)
}

const file = val('--targets')
if (!file) {
  console.error('用法: purge-selfheal.mjs --targets targets.json [--apply] | --reset')
  process.exit(2)
}
const targets = JSON.parse(fs.readFileSync(file, 'utf8')).allow || []
const apply = has('--apply')
const judge = (text) => {
  try {
    return JSON.parse(execFileSync('node', [JUDGE, text], { encoding: 'utf8' }))
  } catch {
    return null
  }
}

let round = 0
let healed = 0
while (round < 5) {
  round += 1
  const blocked = []
  for (const text of targets) {
    const j = judge(text)
    if (!j) continue
    if (j.failed.length > 0) blocked.push({ text, verdict: j.verdict })
  }
  console.log(`第 ${round} 轮：${targets.length - blocked.length}/${targets.length} 放行`)
  if (!blocked.length) {
    console.log('全部放行')
    break
  }
  for (const b of blocked) console.log(`  仍拦：${b.text} → ${b.verdict}`)
  if (!apply) {
    console.log('（未加 --apply，不写入样本。加 --apply 会把这些请求记为「物」样本）')
    break
  }
  for (const b of blocked) {
    execFileSync('node', [JUDGE, '--record', b.text, 'object'], { stdio: 'pipe' })
    healed += 1
  }
  console.log(`  已写入 ${blocked.length} 条纠正样本`)
}

console.log(`\n完成：写入 ${healed} 条；样本库共 ${(JSON.parse(fs.readFileSync(STORE, 'utf8')).samples || []).length} 条`)
console.log('提醒：样本会让相似请求永久放行，需定期 --reset 或抽查。')

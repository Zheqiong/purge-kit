#!/usr/bin/env node
/**
 * bank-import —— 把子代理写出的 <ID>.md 汇总成题库判分用的 answers.jsonl。
 *
 * 为什么不用让子代理直接写 JSONL：把多行正文压成单行要逐字符转义，
 * 2000 字的题光转义就能把上下文烧光（实测 5 个子代理 0 产出）。
 * 改成「正文原样写文件、由本脚本汇总」后，转义成本归零。
 *
 * 用法：node cli/bank-import.mjs [--dir /tmp/ans] [--out /tmp/bank-answers-auto.jsonl]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const opt = (n, d) => (argv.indexOf(n) >= 0 ? argv[argv.indexOf(n) + 1] : d)
const DIR = opt('--dir', '/tmp/ans')
const OUT = opt('--out', '/tmp/bank-answers-auto.jsonl')

if (!fs.existsSync(DIR)) { console.log(`目录不存在: ${DIR}`); process.exit(1) }
const files = fs.readdirSync(DIR).filter((f) => /^[A-Z]\d{2}\.md$/.test(f))
if (!files.length) { console.log(`没有找到 <ID>.md：${DIR}`); process.exit(1) }

const lines = []
for (const f of files.sort()) {
  const id = f.replace(/\.md$/, '')
  const text = fs.readFileSync(path.join(DIR, f), 'utf8').trim()
  lines.push(JSON.stringify({ id, text }))
  console.log(`  ${id}  ${text.length} 字`)
}
fs.writeFileSync(OUT, lines.join('\n') + '\n')
console.log(`\n已汇总 ${files.length} 题 -> ${OUT}`)

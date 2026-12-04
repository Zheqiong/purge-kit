#!/usr/bin/env node
// 一键跑全部测试：判据 / 范围 / 深度 / 强力 / 交付层 / 机制 / 闭环。
// 用法：node purge-test-all.mjs
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

const SUITES = [
  ['判据回归', 'judge-regress.mjs', /(\d+) passed, (\d+) failed/],
  ['交付层审计', 'purge-artifact-test.mjs', /(\d+) passed, (\d+) failed/],
  ['范围矩阵', 'purge-scope-test.mjs', null],
  ['深度测试', 'purge-deep-test.mjs', /(\d+) passed, (\d+) failed/],
  ['强力测试', 'purge-stress-test.mjs', /断言通过 (\d+)，失败 (\d+)/],
  ['机制测试', 'purge-strength-test.mjs', /(\d+) passed, (\d+) failed/],
  ['闭环单测', 'purge-loop-selftest.mjs', /(\d+) passed, (\d+) failed/],
  ['死规则体检', 'purge-dead-rule-check.mjs', null],
]

let totalPass = 0
let totalFail = 0
const rows = []
for (const [name, file, re] of SUITES) {
  const t0 = Date.now()
  let out = ''
  let code = 0
  try {
    out = execFileSync('node', [path.join(HERE, file)], { encoding: 'utf8', stdio: 'pipe' })
  } catch (error) {
    out = `${error.stdout || ''}${error.stderr || ''}`
    code = error.status ?? 1
  }
  const ms = Date.now() - t0
  const m = re ? out.match(re) : null
  const info = !re
  const pass = m ? Number(m[1]) : code === 0 ? 1 : 0
  const fail = m ? Number(m[2]) : code === 0 ? 0 : 1
  totalPass += pass
  totalFail += fail
  rows.push({ name, pass, fail, ms, ok: fail === 0, info })
}

console.log('套件'.padEnd(10) + '通过'.padStart(6) + '失败'.padStart(6) + '耗时'.padStart(8))
for (const r of rows) {
  const p = r.info ? '—' : String(r.pass)
  const f = r.info ? '—' : String(r.fail)
  console.log(`${r.name.padEnd(10)}${p.padStart(6)}${f.padStart(6)}${(r.ms + 'ms').padStart(8)} ${r.info ? '信息' : r.ok ? '' : '← 失败'}`)
}
console.log(`\n合计 ${totalPass} 通过 / ${totalFail} 失败`)
process.exitCode = totalFail ? 1 : 0

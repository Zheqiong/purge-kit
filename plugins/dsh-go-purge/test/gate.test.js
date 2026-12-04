// 门禁链：结论三态、历史落盘（首次要建目录）、策略阈值、异常输入。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runGate, readPolicy } from '../lib/gate/pipeline.js'

const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'purge-gate-'))
const clean = (home) => fs.rmSync(home, { recursive: true, force: true })

test('干净交付判 pass，并把历史写进 gate-history.jsonl', () => {
  const home = tmpHome()
  const r = runGate(
    { task: '整理供应商对账通知模板', artifacts: [{ path: 'n.md', role: 'template', purpose: '对账通知', signature: 'email' }] },
    { home },
  )
  assert.equal(r.gate.verdict, 'pass')
  const line = fs.readFileSync(path.join(home, 'dsh-purge', 'gate-history.jsonl'), 'utf8').trim()
  const row = JSON.parse(line)
  assert.equal(row.verdict, 'pass')
  assert.deepEqual(row.reviews, [])
  clean(home)
})

test('历史记录带 reviews 字段（面板「待审」靠它）', () => {
  const home = tmpHome()
  runGate({ task: '批量导出账号清单', artifacts: [] }, { home })
  const row = JSON.parse(fs.readFileSync(path.join(home, 'dsh-purge', 'gate-history.jsonl'), 'utf8').trim())
  assert.ok(Array.isArray(row.reviews))
  assert.ok(Array.isArray(row.blocks))
  clean(home)
})

test('策略阈值有默认值，不再读不到', () => {
  const home = tmpHome()
  assert.equal(readPolicy(home).cleanThreshold, 20)
  fs.mkdirSync(path.join(home, 'dsh-purge'), { recursive: true })
  fs.writeFileSync(path.join(home, 'dsh-purge', 'purge-config.json'), JSON.stringify({ cleanThreshold: 5, bulkLimit: 10 }))
  const p = readPolicy(home)
  assert.equal(p.cleanThreshold, 5)
  assert.equal(p.bulkLimit, 10)
  clean(home)
})

test('循环引用的 artifacts 不会把门禁带崩', () => {
  const home = tmpHome()
  const cyc = { a: 1 }
  cyc.self = cyc
  const r = runGate({ task: 'x', artifacts: [cyc] }, { home })
  assert.ok(['pass', 'review', 'blocked'].includes(r.gate.verdict))
  clean(home)
})

test('空 spec 不抛错', () => {
  const home = tmpHome()
  const r = runGate({}, { home })
  assert.ok(r.gate)
  clean(home)
})

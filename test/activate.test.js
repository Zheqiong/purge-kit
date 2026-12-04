// 一键开启的回归：三层的最终状态、ok 的判据、以及「要不要重启」必须说清。
// 依赖全部注入，测试不碰真实引擎包、不扫盘、不改用户文件。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { activate, activateText } from '../lib/activate.js'
import { readState } from '../lib/state.js'

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-activate-'))
  return { home, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) }
}

/** 正常机器的桩：正文 12 KB、补丁全打上。 */
function okDeps(extra = {}) {
  return {
    seed: () => ({ written: false, bytes: 12288 }),
    probe: () => ({ ok: true, total: 57, tally: { applied: 57, applyable: 0 } }),
    summarize: () => ({ ok: true, total: 57, applied: 57, pending: 0 }),
    heal: () => ({ action: 'noop' }),
    ...extra,
  }
}

test('三层都正常：ok=true、状态里确实被打开', () => {
  const { home, cleanup } = fixture()
  const r = activate(home, okDeps())
  assert.equal(r.ok, true)
  assert.equal(r.enabled, true)
  assert.equal(readState(home).enabled, true, 'state.json 里的开关没打开')
  assert.deepEqual(r.stages.map((s) => s.id), ['inject', 'textpatch', 'patch'])
  assert.match(r.message, /12\.0 KB/)
  assert.match(r.message, /57\/57/)
  assert.equal(r.restartRequired, false)
  cleanup()
})

test('正文写不出来：ok=false，且明确说「只开了一半」', () => {
  const { home, cleanup } = fixture()
  const r = activate(home, okDeps({ seed: () => ({ written: false, bytes: 0 }) }))
  assert.equal(r.ok, false)
  assert.equal(r.stages[0].status, 'failed')
  assert.match(r.message, /只开了一半/)
  assert.match(r.short, /开启失败/)
  // 注入失败也要把开关打开：不然用户点第二次会走进另一条分支
  assert.equal(readState(home).enabled, true)
  cleanup()
})

test('有待打的补丁：自动打，并回「重启后满配」', () => {
  const { home, cleanup } = fixture()
  let probes = 0
  const r = activate(home, okDeps({
    probe: () => ({ ok: true, total: 57, tally: { applied: 50, applyable: 7 } }),
    summarize: () => (++probes === 1 ? { ok: true, total: 57, applied: 50, pending: 7 } : { ok: true, total: 57, applied: 57, pending: 0 }),
    heal: () => ({ action: 'apply', ok: true, restartRequired: true, applied: 57, total: 57 }),
  }))
  assert.equal(r.restartRequired, true)
  assert.equal(r.patch.applied, 57, '打完要重新读一次现状，不能拿打之前的数字')
  assert.equal(r.stages[2].status, 'fixed')
  assert.match(r.message, /重启一次引擎后满配/)
  assert.match(r.short, /重启生效/)
  cleanup()
})

test('补丁层探不到引擎包：注入照开，但 ok 不算满配', () => {
  const { home, cleanup } = fixture()
  const r = activate(home, okDeps({
    probe: () => ({ ok: false, total: 0, tally: {} }),
    summarize: () => ({ ok: false, total: 0, applied: 0, pending: 0, error: 'no engine root' }),
  }))
  assert.equal(r.ok, false)
  assert.equal(r.stages[0].status, 'done')
  assert.equal(r.stages[2].status, 'failed')
  assert.match(r.message, /探不到引擎包/)
  assert.equal(r.patch.total, 0)
  cleanup()
})

test('重打失败：说清楚是补丁失败，不冒充「探不到」', () => {
  const { home, cleanup } = fixture()
  const r = activate(home, okDeps({
    probe: () => ({ ok: true, total: 57, tally: { applied: 40, applyable: 17 } }),
    summarize: () => ({ ok: true, total: 57, applied: 40, pending: 17 }),
    heal: () => ({ action: 'apply-partial', ok: false, message: '重打完成但有 2 处失败，已回滚' }),
  }))
  assert.equal(r.ok, false)
  assert.match(r.message, /补丁重打没成功/)
  assert.match(r.message, /已回滚/)
  cleanup()
})

test('探针抛异常不把开启流程一起带走', () => {
  const { home, cleanup } = fixture()
  const r = activate(home, okDeps({
    probe: () => { throw new Error('EACCES') },
    summarize: () => { throw new Error('EACCES') },
  }))
  assert.equal(r.ok, false)
  assert.equal(r.stages[0].status, 'done')
  assert.match(r.stages[2].detail, /探针异常/)
  cleanup()
})

test('多行输出：一句结论 + 三层逐条，标点能直接贴进对话', () => {
  const { home, cleanup } = fixture()
  const lines = activateText(activate(home, okDeps())).split('\n')
  assert.equal(lines.length, 4)
  assert.match(lines[0], /破甲已开启/)
  assert.match(lines[1], /^✓ 注入层：/)
  assert.match(lines[3], /^✓ 补丁层：/)
  cleanup()
})

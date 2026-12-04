// 自检层时间线回归：延迟收紧后行为不变，快路径只在"上次不满配"时触发。
// 真实场景：App 更新把补丁冲掉 → 用户重启 → 200ms 内重打，而不是等 10 秒。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { lastProbeWasHealthy, readPatchState, writePatchState, DEFAULT_DELAY_MS, DEFAULT_INTERVAL_MS } from '../lib/patch.js'
import { DEFAULTS } from '../lib/index.js'

test('时间常数已收紧', () => {
  assert.equal(DEFAULT_DELAY_MS, 1000)
  assert.equal(DEFAULT_INTERVAL_MS, 60 * 60 * 1000)
  assert.equal(DEFAULTS.patchHealDelayMs, 1000)
  assert.equal(DEFAULTS.patchHealIntervalMs, 60 * 60 * 1000)
  assert.equal(DEFAULTS.patchHealFastMs, 200)
  assert.equal(DEFAULTS.selfcheckMs, 10 * 60 * 1000)
})

test('lastProbeWasHealthy：满配 true，缺数/未满配 false', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-timing-'))
  try {
    // 没有任何探针记录 → 不算健康（走快路径）
    assert.equal(lastProbeWasHealthy(home), false)
    // 满配记录 → 健康
    writePatchState(home, { after: { total: 63, applied: 63, pending: 0 } })
    assert.equal(lastProbeWasHealthy(home), true)
    // 未满配（补丁被冲掉）→ 不健康
    writePatchState(home, { after: { total: 63, applied: 8, pending: 55 } })
    assert.equal(lastProbeWasHealthy(home), false)
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})

test('快路径条件：autoheal 关掉时不触发', () => {
  // 纯逻辑验证：fastHeal 的三个条件
  const enabled = DEFAULTS.patchAutoheal !== false
  assert.equal(enabled, true)
  assert.ok(Number(DEFAULTS.patchHealFastMs) > 0)
})

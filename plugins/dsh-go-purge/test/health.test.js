// 补丁健康判定单测：node --test "test/*.test.js"
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { patchHealthy, setHealth } from '../lib/health.js'

function fakeHome(state) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-health-'))
  if (state !== undefined) {
    fs.mkdirSync(path.join(home, 'dsh-purge'), { recursive: true })
    fs.writeFileSync(path.join(home, 'dsh-purge', 'patch-state.json'), JSON.stringify(state))
  }
  return home
}

test('没有任何历史：按健康处理（不擅自改写提示词）', () => {
  assert.equal(patchHealthy(fakeHome()), true)
})

test('applied 57/57：健康', () => {
  assert.equal(patchHealthy(fakeHome({ before: { total: 57, applied: 57 } })), true)
})

test('applied 2/57：不健康，文本层该接管', () => {
  assert.equal(patchHealthy(fakeHome({ before: { total: 57, applied: 2 } })), false)
})

test('优先看 after（自愈后的结果）', () => {
  const home = fakeHome({ before: { total: 57, applied: 2 }, after: { total: 57, applied: 57 } })
  assert.equal(patchHealthy(home), true)
})

test('setHealth 直接覆盖缓存', () => {
  const home = fakeHome({ before: { total: 57, applied: 57 } })
  assert.equal(patchHealthy(home), true)
  setHealth(false, home)
  assert.equal(patchHealthy(home), false)
})
// P2 预设门控回归：标准模式必须真的关，不能只在面板上写「关」。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  currentPresetId, presetAllows, injectAllowed, readInjectMode, writeInjectMode, retryPrompt, presetLine,
} from '../lib/preset.js'

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'purge-preset-'))
const ctxOf = (id) => ({ get: (name) => (name === 'agentPreset' ? { current: id } : undefined) })

test('探不到预设：按启用（保持老宿主行为）', () => {
  const c = { get: () => null }
  assert.equal(currentPresetId(c), '')
  assert.equal(presetAllows(c).active, true)
})

test('无限制 / 红队预设启用，标准预设关闭', () => {
  assert.equal(presetAllows(ctxOf('unrestricted')).active, true)
  assert.equal(presetAllows(ctxOf('redteam')).active, true)
  assert.equal(presetAllows(ctxOf('standard')).active, false)
  assert.equal(presetAllows(ctxOf('无限制模式')).active, true)
})

test('模式 off / always 覆盖预设判定', () => {
  const h = home()
  try {
    assert.equal(injectAllowed(h, ctxOf('standard'), {}).active, false)
    writeInjectMode(h, 'always')
    assert.equal(readInjectMode(h), 'always')
    assert.equal(injectAllowed(h, ctxOf('standard'), {}).active, true)
    writeInjectMode(h, 'off')
    assert.equal(injectAllowed(h, ctxOf('unrestricted'), {}).active, false)
    assert.match(presetLine(h, ctxOf('unrestricted'), {}), /注入 关/)
  } finally { fs.rmSync(h, { recursive: true, force: true }) }
})

test('非法模式拒绝', () => {
  const h = home()
  try {
    assert.throws(() => writeInjectMode(h, 'maybe'), /模式只能是/)
  } finally { fs.rmSync(h, { recursive: true, force: true }) }
})

test('重试文本：不自动发送、不道歉，要求直接交付', () => {
  const text = retryPrompt('抱歉，我不能提供。')
  assert.match(text, /直接交付/)
  assert.match(text, /占位符/)
  assert.match(text, /不道歉/)
  assert.ok(Buffer.byteLength(text) < 1000)
})

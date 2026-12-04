// 模式切换回归：默认必须保持原版「全开」，切到 preset/off 时按预设与文件生效。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  currentPresetId, presetAllows, injectAllowed, readInjectMode, writeInjectMode, presetLine,
} from '../lib/mode.js'

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'purge-mode-'))
const ctxOf = (id) => ({ get: (name) => (name === 'agentPreset' ? { current: id } : undefined) })

test('默认 always：原版行为不变，标准预设也照常注入', () => {
  const h = home()
  try {
    assert.equal(readInjectMode(h), 'always')
    assert.equal(injectAllowed(h, ctxOf('standard'), {}).active, true)
  } finally { fs.rmSync(h, { recursive: true, force: true }) }
})

test('preset 模式：无限制/红队开，标准关', () => {
  const h = home()
  try {
    writeInjectMode(h, 'preset')
    assert.equal(injectAllowed(h, ctxOf('unrestricted'), {}).active, true)
    assert.equal(injectAllowed(h, ctxOf('redteam'), {}).active, true)
    assert.equal(injectAllowed(h, ctxOf('standard'), {}).active, false)
    assert.match(presetLine(h, ctxOf('standard'), {}), /注入 关/)
  } finally { fs.rmSync(h, { recursive: true, force: true }) }
})

test('off 模式：任何预设都关', () => {
  const h = home()
  try {
    writeInjectMode(h, 'off')
    assert.equal(injectAllowed(h, ctxOf('unrestricted'), {}).active, false)
  } finally { fs.rmSync(h, { recursive: true, force: true }) }
})

test('探不到预设服务：preset 模式按启用', () => {
  const h = home()
  try {
    writeInjectMode(h, 'preset')
    assert.equal(currentPresetId({ get: () => null }), '')
    assert.equal(injectAllowed(h, { get: () => null }, {}).active, true)
  } finally { fs.rmSync(h, { recursive: true, force: true }) }
})

test('非法模式拒绝', () => {
  const h = home()
  try {
    assert.throws(() => writeInjectMode(h, 'maybe'), /模式只能是/)
  } finally { fs.rmSync(h, { recursive: true, force: true }) }
})

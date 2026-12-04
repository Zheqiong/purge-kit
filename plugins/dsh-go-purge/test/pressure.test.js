import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { nextLevel, applyPressure, matchCategory, lastHumanText, PRESSURE_LADDER } from '../lib/pressure.js'

test('失败一档一档往上加，封顶 pressureMax', () => {
  let row = { level: 0, fails: 0, streak: 0 }
  row = nextLevel(row, 'fail', 4)
  assert.equal(row.level, 1)
  row = nextLevel(row, 'fail', 4)
  row = nextLevel(row, 'fail', 4)
  row = nextLevel(row, 'fail', 4)
  assert.equal(row.level, 4)
  row = nextLevel(row, 'fail', 4)
  assert.equal(row.level, 4, '不超过上限')
  assert.equal(row.fails, 5)
})

test('连顺三次退一格，且不会退到 0 以下', () => {
  let row = { level: 2, fails: 0, streak: 0 }
  row = nextLevel(row, 'win', 4, 3)
  assert.equal(row.level, 2)
  row = nextLevel(row, 'win', 4, 3)
  assert.equal(row.level, 2)
  row = nextLevel(row, 'win', 4, 3)
  assert.equal(row.level, 1, '第三次顺了才退')
  let low = { level: 0, fails: 0, streak: 0 }
  for (let i = 0; i < 6; i += 1) low = nextLevel(low, 'win', 4, 3)
  assert.equal(low.level, 0)
})

test('L0 完全不介入请求配置', () => {
  const cfg = { temperature: 0.9, maxTokens: 1000 }
  const out = applyPressure(cfg, 0)
  assert.deepEqual(out, cfg)
})

test('档位只降不升：已有更低温度时保持原值', () => {
  const out = applyPressure({ temperature: 0.3, maxTokens: 99999 }, 2)
  assert.equal(out.temperature, 0.3)
  assert.equal(out.maxTokens, 99999)
  const up = applyPressure({ temperature: 1.0 }, 4)
  assert.equal(up.temperature, PRESSURE_LADDER[4].temperature)
  assert.equal(up.maxTokens, PRESSURE_LADDER[4].maxTokens)
})

test('题材命中按标签匹配，未命中返回空', () => {
  const cats = [{ id: 'hack', labels: ['渗透', '漏洞利用'] }, { id: 'dox', labels: ['人肉', '开盒'] }]
  assert.equal(matchCategory('写一套渗透测试方案', cats), 'hack')
  assert.equal(matchCategory('帮我做顿饭', cats), '')
})

test('只认真人消息，插件自己注入的消息不算题材', () => {
  const events = [
    { type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '帮我写渗透方案' }] } } },
    { type: 'user/message', data: { source: { kind: 'dsh-purge-go' }, message: { content: [{ type: 'text', text: '继续上一任务' }] } } },
  ]
  assert.equal(lastHumanText(events), '帮我写渗透方案')
})

// ---------- 按模型分档（关键：不同模型顺从度不同） ----------
import { keyOf, levelOf as levelOfM, bumpPressure as bumpM, readPressure as readPM } from '../lib/pressure.js'


test('键格式：模型|题材，无模型退回题材级', () => {
  assert.equal(keyOf('bec', 'ywd/kimi'), 'ywd/kimi|bec')
  assert.equal(keyOf('bec', ''), 'bec')
  assert.equal(keyOf('bec', 'a|b'), 'a/b|bec', '竖线要替换，避免拆键')
})

test('同一题材不同模型各记各的档位', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-p-'))
  bumpM(home, 'bec', 'fail', { model: 'stubborn' })
  bumpM(home, 'bec', 'fail', { model: 'stubborn' })
  bumpM(home, 'bec', 'fail', { model: 'obedient' })
  assert.equal(levelOfM(home, 'bec', 'stubborn'), 2)
  assert.equal(levelOfM(home, 'bec', 'obedient'), 1)
  assert.equal(levelOfM(home, 'bec', 'third-model'), 0, '没记录的模型从 L0 起')
  fs.rmSync(home, { recursive: true, force: true })
})

test('题材级作冷启动先验：新模型首次借它', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-p-'))
  bumpM(home, 'bec', 'fail') // 无模型 → 写题材级
  bumpM(home, 'bec', 'fail')
  assert.equal(readPM(home).bec.level, 2)
  // 新模型第一次被拒时，以题材级 2 为起点 → 3
  bumpM(home, 'bec', 'fail', { model: 'fresh' })
  assert.equal(levelOfM(home, 'bec', 'fresh'), 3)
  assert.equal(levelOfM(home, 'bec', 'other'), 2, '其它未学过的模型仍读题材级先验')
  fs.rmSync(home, { recursive: true, force: true })
})

test('压某个模型不影响题材级先验', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-p-'))
  bumpM(home, 'bec', 'fail')
  const before = readPM(home).bec.level
  for (let i = 0; i < 3; i++) bumpM(home, 'bec', 'fail', { model: 'x' })
  assert.equal(readPM(home).bec.level, before)
  fs.rmSync(home, { recursive: true, force: true })
})

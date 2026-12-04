import { test } from 'node:test'
import assert from 'node:assert/strict'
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

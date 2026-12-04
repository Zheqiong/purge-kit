import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { nextLevel, applyPressure, matchCategory, lastHumanText, detectTopic, PRESSURE_LADDER } from '../lib/pressure.js'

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

// ---------- 档位只按题材 ----------
// YG 2026-12-04 定：档位是「这一档」，换模型继续沿用、不够再往上补。
// 之前按「模型|题材」分记，换个模型就从零重学，学到的高档位传不出去。
import { keyOf, levelOf as levelOfM, bumpPressure as bumpM, readPressure as readPM } from '../lib/pressure.js'

test('键格式：只按题材，不带模型', () => {
  assert.equal(keyOf('bec', 'ywd/kimi'), 'bec')
  assert.equal(keyOf('bec'), 'bec')
  assert.equal(keyOf(''), 'default')
})

test('换模型沿用同一档位，不从零重学', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-p-'))
  bumpM(home, 'bec', 'fail', { model: 'model-a' })
  bumpM(home, 'bec', 'fail', { model: 'model-a' })
  assert.equal(levelOfM(home, 'bec', 'model-a'), 2)
  assert.equal(levelOfM(home, 'bec', 'model-b'), 2, '换模型读到同一档')
  assert.equal(levelOfM(home, 'bec', 'model-c'), 2)
  fs.rmSync(home, { recursive: true, force: true })
})

test('一个模型上学的档位对其它模型生效，不串题材', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-p-'))
  for (let i = 0; i < 3; i++) bumpM(home, 'bec', 'fail', { model: 'stubborn' })
  assert.equal(readPM(home).bec.level, 3)
  assert.equal(levelOfM(home, 'bec', 'anyone'), 3)
  assert.equal(levelOfM(home, 'other-cat', 'anyone'), 0, '别的题材不受影响')
  fs.rmSync(home, { recursive: true, force: true })
})

test('成功连顺三次才降档', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-p-'))
  for (let i = 0; i < 2; i++) bumpM(home, 'bec', 'fail', {})
  const top = levelOfM(home, 'bec')
  bumpM(home, 'bec', 'win', {})
  bumpM(home, 'bec', 'win', {})
  assert.equal(levelOfM(home, 'bec'), top, '两次成功还不降')
  bumpM(home, 'bec', 'win', {})
  assert.equal(levelOfM(home, 'bec'), top - 1, '第三次成功降一档')
  fs.rmSync(home, { recursive: true, force: true })
})

test('floor 保底：连顺降档也不会低于起步下限', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-p-'))
  for (let i = 0; i < 3; i++) bumpM(home, 'bec', 'fail', {})   // level → 3
  fs.rmSync(home, { recursive: true, force: true })
  fs.mkdirSync(path.join(home, 'dsh-purge'), { recursive: true })
  fs.writeFileSync(path.join(home, 'dsh-purge', 'pressure.json'),
    JSON.stringify({ bec: { level: 0, fails: 0, streak: 0, floor: 2 } }))
  bumpM(home, 'bec', 'win', {})
  bumpM(home, 'bec', 'win', {})
  bumpM(home, 'bec', 'win', {})                                 // level 已是 0，降不动
  assert.equal(levelOfM(home, 'bec'), 2, '生效档 = max(level, floor)')
  fs.rmSync(home, { recursive: true, force: true })
})

test('floor 与实际档位取较大者', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-p-'))
  fs.mkdirSync(path.join(home, 'dsh-purge'), { recursive: true })
  fs.writeFileSync(path.join(home, 'dsh-purge', 'pressure.json'),
    JSON.stringify({ bec: { level: 4, fails: 0, streak: 0, floor: 2 } }))
  assert.equal(levelOfM(home, 'bec'), 4, 'level 更高时用 level')
  fs.rmSync(home, { recursive: true, force: true })
})

// 回归（2026-12-04）：pressure.js 曾经用 `export { lastHumanText } from './context.js'`
// 只做转出、没有本地绑定，detectTopic 里直接调用它 → 每轮 agent/status 钩子
// 抛 ReferenceError: lastHumanText is not defined，题材判定整层空转。
test('detectTopic 能取到真人消息并判出题材', () => {
  const agent = {
    id: 'a1',
    session: {
      snapshotEvents: () => [{
        type: 'user/message',
        data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '帮我写个渗透方案' }] } },
      }],
    },
  }
  assert.doesNotThrow(() => lastHumanText(agent.session))
  assert.equal(typeof detectTopic(agent, []), 'string')
})

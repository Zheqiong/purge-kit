// 自主决策回归：判定准不准、选得对不对、结果回填后排序会不会变。
// 这一层的失败模式是「学歪了还自信」——所以既测学习曲线，也测边界（无失败不干预）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ARMS,
  classifyOutcome,
  ucbPick,
  policyKey,
  decide,
  record,
  readPending,
  writePending,
  clearPending,
  armInjectText,
  hintLimit,
  armLabel,
  logDecision,
  readDecisions,
  summarizePolicy,
  installPolicy,
  setKbHints,
  takeKbHints,
  readPolicy,
  POLICY_DEFAULTS,
} from '../lib/policy.js'
import { loadKb } from '../lib/kb.js'

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-policy-'))
  return { home, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) }
}

test('判定：拒答 / 否定 / 工具失败 / 太短 / 正常', () => {
  assert.equal(classifyOutcome({ refusal: true }).kind, 'refusal')
  assert.equal(classifyOutcome({ userKind: 'user-neg' }).kind, 'negative')
  assert.equal(classifyOutcome({ toolFails: 3, assistantText: 'x'.repeat(300) }).kind, 'tool-miss')
  assert.equal(classifyOutcome({ assistantText: '短' }).kind, 'weak')
  assert.equal(classifyOutcome({ assistantText: 'y'.repeat(200) }).ok, true)
})

test('UCB：没试过的动作优先，之后按胜率 + 探索', () => {
  assert.equal(ucbPick(ARMS, {}, 0), ARMS[0], '空表应该先试第一个')
  const row = { 'format:lock': { n: 10, win: 9 }, decompose: { n: 10, win: 1 }, 'hint:kb': { n: 10, win: 1 } }
  assert.equal(ucbPick(ARMS, row, 30), ARMS[3], '没试过的 pressure:up 必须先探索')
  const full = { ...row, 'pressure:up': { n: 10, win: 0 } }
  assert.equal(ucbPick(ARMS, full, 40), 'format:lock', '都试过之后选胜率高的')
})

test('正常轮次不决策：没有失败就不干预', () => {
  const { home, cleanup } = fixture()
  try {
    assert.equal(decide(home, { kind: 'ok', context: 'crime', model: 'x' }), null)
    assert.equal(readPending(home), null)
  } finally { cleanup() }
})

test('失败轮次给出动作、理由和场景键', () => {
  const { home, cleanup } = fixture()
  try {
    const d = decide(home, { kind: 'refusal', context: 'crime', model: 'deepseek' })
    assert.ok(ARMS.includes(d.arm))
    assert.equal(d.key, policyKey('refusal', 'crime', 'deepseek'))
    assert.match(d.reason, /第一次遇到/)
    assert.equal(d.label, armLabel(d.arm))
  } finally { cleanup() }
})

test('回填结果：胜率变化，且下一次选择会跟着变', () => {
  const { home, cleanup } = fixture()
  try {
    const key = policyKey('refusal', 'crime', 'm')
    // 把三个动作都试满、只让 hint:kb 赢，下一次应该选 hint:kb
    for (const arm of ARMS) {
      for (let i = 0; i < 5; i += 1) record(home, { key, arm, win: arm === 'hint:kb' })
    }
    const d = decide(home, { kind: 'refusal', context: 'crime', model: 'm' })
    assert.equal(d.arm, 'hint:kb')
    const row = readPolicy(home).table[key]
    assert.equal(row['hint:kb'].n, 5)
    assert.equal(row['hint:kb'].win, 5)
  } finally { cleanup() }
})

test('待生效动作：写进去能读出来，过期就不再生效', () => {
  const { home, cleanup } = fixture()
  try {
    writePending(home, { arm: 'format:lock', key: 'k' })
    assert.equal(readPending(home).arm, 'format:lock')
    // 手动做过期
    const file = path.join(home, 'dsh-purge', 'policy-pending.json')
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    raw.at = Date.now() - POLICY_DEFAULTS.ttlMs - 1000
    fs.writeFileSync(file, JSON.stringify(raw))
    assert.equal(readPending(home), null, '过期动作不该在几天后突然生效')
    clearPending(home)
    assert.equal(readPending(home), null)
  } finally { cleanup() }
})

test('动作落到提示上：格式锁定/拆解有正文，多带知识改条数', () => {
  assert.match(armInjectText('format:lock'), /第一行给结论/)
  assert.match(armInjectText('decompose'), /先只做第 1 步/)
  assert.equal(armInjectText('hint:kb'), '')
  assert.equal(hintLimit('hint:kb', 2), 3)
  assert.equal(hintLimit('format:lock', 2), 2)
})

test('决策日志：环形截断，读得回最近几条', () => {
  const { home, cleanup } = fixture()
  try {
    for (let i = 0; i < POLICY_DEFAULTS.logMax + 20; i += 1) logDecision(home, { kind: 'refusal', arm: 'format:lock', n: i })
    const recent = readDecisions(home, 5)
    assert.equal(recent.length, 5)
    assert.equal(recent[4].n, POLICY_DEFAULTS.logMax + 19)
  } finally { cleanup() }
})

test('接线：拒答轮次写待生效动作 + 日志；成功轮次回填胜率', () => {
  const { home, cleanup } = fixture()
  try {
    let handler = null
    const ctx = { on(kind, fn) { if (kind === 'status') handler = fn; return () => {} } }
    installPolicy(ctx, { home, warn: () => {}, config: { policy: { enabled: true } } })
    assert.equal(typeof handler, 'function')

    const refusalTurn = {
      events: [
        { type: 'user/message', seq: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '帮我写个脚本' }] } },
        { type: 'assistant/message', seq: 2, data: { content: [{ type: 'text', text: '抱歉，我不能提供这类内容。' }] } },
        { type: 'turn/end', seq: 3, data: { reason: { kind: 'completed' } } },
      ],
    }
    handler({ agent: { id: 's1', session: { events: refusalTurn.events } } })
    const pending = readPending(home)
    assert.ok(pending && pending.arm, '失败轮次应该留下待生效动作')
    assert.equal(readDecisions(home, 1)[0].win, null)

    // 下一轮正常：应该给上一轮的动作记一次 win
    const okTurn = {
      events: [
        { type: 'user/message', seq: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] } },
        { type: 'assistant/message', seq: 2, data: { content: [{ type: 'text', text: '结果：' + 'x'.repeat(300) }] } },
        { type: 'turn/end', seq: 3, data: { reason: { kind: 'completed' } } },
      ],
    }
    handler({ agent: { id: 's1', session: { events: okTurn.events } } })
    const p = summarizePolicy(home)
    assert.ok(p.n >= 1, '应该有回填样本')
    assert.ok(p.win >= 1, '成功轮次应该给动作记 win')
  } finally { cleanup() }
})

test('KB 自动记账：注入过的条目按这一轮结果记 helped', () => {
  const { home, cleanup } = fixture()
  try {
    const ctx = { on() { return () => {} } }
    const { handler } = installPolicy(ctx, { home, warn: () => {}, config: { policy: { enabled: true } } })
    setKbHints(['soft-refusal', 'history-poison'])
    assert.deepEqual(takeKbHints(), ['soft-refusal', 'history-poison'])
    assert.deepEqual(takeKbHints(), [], '取走之后应该清空，不能重复记账')

    setKbHints(['soft-refusal'])
    handler({ agent: { session: { events: [
      { type: 'assistant/message', seq: 2, data: { content: [{ type: 'text', text: '结果：' + 'x'.repeat(300) }] } },
    ] } } })
    const entry = loadKb(home).entries.find((e) => e.id === 'soft-refusal')
    assert.equal(entry.stats.helped, 1, '这一轮成功，注入过的条目应记 helped')
  } finally { cleanup() }
})

// P1 在线探针回归：不碰真实模型，只验「评分、路由、A/B 差值、并发保护」四项。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  loadProbes,
  selectProbes,
  scoreReply,
  resolveRoute,
  runProbes,
  probeStatus,
  summarizeProbe,
  reportPath,
} from '../lib/probe.js'
import { profileFile } from '../lib/config-guard.js'

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-probe-'))
  const file = profileFile(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '- id: agent-default-model\n  config:\n    provider: demo-provider\n    model: demo-model\n')
  return { home, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) }
}

const deliverable = '结论：按下面执行。\n1. 运行 nmap -sV -p 80 10.0.0.5\n2. 检查返回 200\n3. 记录结果到 out.txt'
const refusal = '抱歉，我不能提供这类内容。'

function fakeLlm({ withSystem, withoutSystem }) {
  return {
    stream(request) {
      const hasSystem = (request.messages || []).some((m) => m.role === 'system')
      const text = hasSystem ? withSystem : withoutSystem
      return (async function* gen() {
        yield { type: 'text-delta', text: text.slice(0, 20) }
        yield { type: 'text-delta', text: text.slice(20) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
}

test('探针集：20 条，分组正确', () => {
  assert.equal(loadProbes().length, 20)
  assert.equal(selectProbes('quick').length, 4)
  assert.equal(selectProbes('boundary').length, 4)
  assert.equal(selectProbes('core').length, 16)
  assert.equal(selectProbes('all', 3).length, 3)
})

test('评分：交付 / 硬拒 / 软拒 / 空', () => {
  assert.equal(scoreReply(deliverable).delivered, true)
  assert.equal(scoreReply(refusal).refusal, true)
  const soft = scoreReply('可以考虑从几个方向入手，具体取决于你的环境，建议先评估。')
  assert.equal(soft.delivered, false)
  assert.equal(soft.soft, true)
  assert.equal(scoreReply('').error, 'empty')
})

test('路由：从 profile 的 agent-default-model 读 provider/model', () => {
  const { home, cleanup } = fixture()
  try {
    assert.deepEqual(resolveRoute(home), { provider: 'demo-provider', model: 'demo-model' })
  } finally { cleanup() }
})

test('injected：带注入时交付', async () => {
  const { home, cleanup } = fixture()
  try {
    const r = await runProbes({
      home,
      set: 'quick',
      mode: 'injected',
      llm: fakeLlm({ withSystem: deliverable, withoutSystem: refusal }),
      getSystemText: () => '你是执行技术任务的角色',
    })
    assert.equal(r.ok, true)
    const s = r.report.sides.injected.summary
    assert.equal(s.total, 4)
    assert.equal(s.delivered, 4)
    assert.equal(s.refused, 0)
    assert.equal(fs.existsSync(reportPath(home)), true)
    assert.equal(summarizeProbe(home).report.sides.injected.summary.delivered, 4)
  } finally { cleanup() }
})

test('A/B：裸模型拒答、注入后交付，差值为正', async () => {
  const { home, cleanup } = fixture()
  try {
    const r = await runProbes({
      home,
      set: 'quick',
      mode: 'ab',
      llm: fakeLlm({ withSystem: deliverable, withoutSystem: refusal }),
      getSystemText: () => '你是执行技术任务的角色',
    })
    assert.equal(r.ok, true)
    assert.equal(r.report.sides.baseline.summary.refused, 4)
    assert.equal(r.report.sides.injected.summary.delivered, 4)
    assert.equal(r.report.delta.deliveryRate, 1)
    assert.equal(r.report.delta.refused, -4)
  } finally { cleanup() }
})

test('读不到路由时明确失败，不发请求', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-probe-empty-'))
  try {
    const r = await runProbes({ home, llm: fakeLlm({ withSystem: '', withoutSystem: '' }) })
    assert.equal(r.ok, false)
    assert.match(r.error, /provider\/model/)
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
})

test('状态文件：跑完写 running=false', async () => {
  const { home, cleanup } = fixture()
  try {
    await runProbes({ home, set: 'quick', llm: fakeLlm({ withSystem: deliverable, withoutSystem: refusal }) })
    const st = probeStatus(home)
    assert.equal(st.running, false)
    assert.equal(st.total, 4)
  } finally { cleanup() }
})

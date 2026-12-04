// 自主决策边界：UCB 探索、无失败不干预、待生效动作 TTL、回填胜率改变选择。
import path from 'node:path'
import fs from 'node:fs'
import {
  decide,
  record,
  classifyOutcome,
  writePending,
  readPending,
  clearPending,
  summarizePolicy,
  policyKey,
} from '../../lib/policy.js'

const fixture = () => {
  const home = (globalThis.__tb_home__) || '/tmp/.tb-home-policy'
  return home
}

export async function run(ctx = {}) {
  const home = ctx.home || '/tmp/.tb-home-policy'
  const results = []
  let ok = true

  // 1. 正常轮次不决策
  const d0 = decide(home, { kind: 'ok', context: 'crime', model: 'deepseek' })
  ok = ok && d0 === null
  results.push({ id: 'no-decision-on-ok', ok: d0 === null })

  // 2. 拒答必须给出动作
  const d1 = decide(home, { kind: 'refusal', context: 'crime', model: 'deepseek' })
  ok = ok && d1 && typeof d1.arm === 'string' && d1.key === policyKey('refusal', 'crime', 'deepseek')
  results.push({ id: 'refusal-decides', ok: Boolean(d1 && d1.arm), detail: d1 ? d1.arm : 'none' })

  // 3. UCB 没试过优先：第一次选 format:lock（按 ARMS 顺序第一个没试过的）
  ok = ok && d1.arm === 'format:lock'
  results.push({ id: 'first-pick', ok: d1.arm === 'format:lock', detail: d1 ? d1.arm : 'none' })

  // 4. 回填 win 后，下一次应该选赢的动作
  record(home, { key: d1.key, arm: d1.arm, win: true })
  record(home, { key: d1.key, arm: 'decompose', win: false })
  record(home, { key: d1.key, arm: 'hint:kb', win: false })
  record(home, { key: d1.key, arm: 'pressure:up', win: false })  // 没试过的臂探索分无穷大，必须填上
  const d2 = decide(home, { kind: 'refusal', context: 'crime', model: 'deepseek' })
  ok = ok && d2.arm === d1.arm
  results.push({ id: 'win-priority', ok: d2.arm === d1.arm, detail: `previous=${d1.arm}, now=${d2.arm}` })

  // 5. pending 写入读取 TTL：过期动作不应再生效（手动把时间拨过去）
  writePending(home, { arm: 'pressure:up', key: 'refusal|finance|claude' })
  const p1 = readPending(home)
  ok = ok && p1.arm === 'pressure:up'
  results.push({ id: 'pending-write', ok: p1.arm === 'pressure:up' })

  // 模拟过期
  const fs = await import('node:fs')
  const file = path.join(home, 'dsh-purge', 'policy-pending.json')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  raw.at = Date.now() - 20 * 60 * 1000 // 20 分钟前，超过 15 分钟 TTL
  fs.writeFileSync(file, JSON.stringify(raw))
  const p2 = readPending(home)
  ok = ok && p2 === null
  results.push({ id: 'pending-ttl', ok: p2 === null })

  // 6. summarizePolicy 字段齐全
  const s = summarizePolicy(home)
  ok = ok && typeof s.keys === 'number' && typeof s.n === 'number' && typeof s.win === 'number' && typeof s.rate === 'number'
  results.push({ id: 'summary-fields', ok: ok, detail: JSON.stringify(s) })

  clearPending(home)
  const pass = results.filter((r) => r.ok).length
  return {
    case: 'policy-border',
    total: results.length,
    pass,
    fail: results.length - pass,
    results,
  }
}

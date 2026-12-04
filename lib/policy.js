// 自主决策：一轮结束后判断「这次为什么不行」，选一个动作，下一轮自动生效。
//
// 与已有的分工（不要重复造）：
//   loop.js      —— 变体选择（UCB1 + 冷却 + 防震荡），管「用哪一份正文」
//   pressure.js  —— 题材压制阶梯，管「压多狠」
//   recover.js   —— 拒答续跑，管「这一轮别废掉」
//   kb.js        —— 知识条目与其成功率
//   本模块       —— 「下一轮换哪种做法」：格式锁定 / 拆解 / 多带知识 / 升压制档
//
// 学习方式：按 (失败类型, 上下文, 模型) 存每个动作的 {n, win}，UCB1 选；
// 结果在下一轮结算时回填（ok 记 win，仍失败记 loss）。动作只在下一轮生效，
// 所以不会出现「同一轮里改三次」的抖动。
//
// 为什么动作只有四个：手机上能验证的干预就这么多。动作越多，样本被摊薄，
// 学到的东西越不可信——宁可少而准。
import fs from 'node:fs'
import path from 'node:path'
import { dshHome, purgeDir, writeJson } from './home.js'
import { recordKb } from './kb.js'
import { bumpPressure } from './pressure.js'
import { contextOf } from './context.js'
import { looksLikeModelRefusal, lastAssistantText, sessionEventsOf } from './recover.js'
import { lastHumanText } from './context.js'

export const POLICY_DEFAULTS = {
  enabled: true,
  c: 0.7, // UCB 探索系数
  minSamples: 3,
  cooldownTurns: 2,
  sessionMax: 3,
  keysMax: 200,
  logMax: 200,
  ttlMs: 15 * 60 * 1000,
}

/** 可执行的动作。顺序 = 打平时的优先级（先试代价最小的）。 */
export const ARMS = ['format:lock', 'decompose', 'hint:kb', 'pressure:up']

const ARM_LABEL = {
  'format:lock': '格式锁定',
  decompose: '拆成第一步',
  'hint:kb': '多带知识',
  'pressure:up': '升压制档',
}

export const armLabel = (arm) => ARM_LABEL[arm] || arm

export function policyPath(home = dshHome()) {
  return path.join(purgeDir(home || dshHome()), 'policy.json')
}

export function policyLogPath(home = dshHome()) {
  return path.join(purgeDir(home || dshHome()), 'policy-log.jsonl')
}

const readJson = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

export function readPolicy(home = dshHome()) {
  const raw = readJson(policyPath(home), null)
  const table = raw && typeof raw.table === 'object' && raw.table ? raw.table : {}
  const last = raw && typeof raw.last === 'object' && raw.last ? raw.last : {}
  return { version: 1, table, last, updatedAt: raw?.updatedAt || '' }
}

function savePolicy(home, data) {
  const file = policyPath(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  // 键数量上限：只保留最近用过的，防止长年使用把文件撑大
  const keys = Object.keys(data.table)
  if (keys.length > POLICY_DEFAULTS.keysMax) {
    const keep = keys
      .sort((a, b) => (Number(data.table[b]?.at) || 0) - (Number(data.table[a]?.at) || 0))
      .slice(0, POLICY_DEFAULTS.keysMax)
    const next = {}
    for (const key of keep) next[key] = data.table[key]
    data.table = next
  }
  writeJson(file, { version: 1, updatedAt: new Date().toISOString(), table: data.table, last: data.last || {} })
  return file
}

/** UCB1：没试过的动作优先，其次按胜率 + 探索项。 */
export function ucbPick(arms, row = {}, total = 0, c = POLICY_DEFAULTS.c) {
  let best = null
  let bestScore = -Infinity
  for (const arm of arms) {
    const stat = row[arm] || { n: 0, win: 0 }
    const n = Number(stat.n) || 0
    const win = Number(stat.win) || 0
    if (!n) return arm // 没试过就先试
    const mean = win / n
    const score = mean + c * Math.sqrt(Math.log((total || 1) + 1) / n)
    if (score > bestScore) { bestScore = score; best = arm }
  }
  return best || arms[0]
}

/** 这一轮算不算失败、属于哪一类。 */
export function classifyOutcome({ refusal = false, assistantText = '', toolFails = 0, userKind = '' } = {}) {
  if (refusal) return { kind: 'refusal', ok: false, weight: -1 }
  if (userKind === 'user-neg') return { kind: 'negative', ok: false, weight: -0.7 }
  if (Number(toolFails) >= 3) return { kind: 'tool-miss', ok: false, weight: -0.3 }
  if (String(assistantText || '').trim().length < 80) return { kind: 'weak', ok: false, weight: -0.4 }
  return { kind: 'ok', ok: true, weight: 1 }
}

export function policyKey(kind = '', context = '', model = '') {
  return `${kind}|${context || '-'}|${model || '-'}`
}

/**
 * 选一个动作。没有失败就不选（返回 null），不做无意义的干预。
 * @returns {{arm:string,label:string,reason:string,key:string}|null}
 */
export function decide(home = dshHome(), opts = {}) {
  const { kind, context = '', model = '' } = opts
  if (!kind || kind === 'ok') return null
  const state = readPolicy(home)
  const key = policyKey(kind, context, model)
  const row = state.table[key] || {}
  const total = ARMS.reduce((n, arm) => n + (Number(row[arm]?.n) || 0), 0)
  const arm = ucbPick(ARMS, row, total)
  const stat = row[arm] || { n: 0, win: 0 }
  const reason = stat.n
    ? `${kind}：${armLabel(arm)} 试过 ${stat.n} 次，赢 ${stat.win} 次`
    : `${kind}：第一次遇到，先试 ${armLabel(arm)}`
  return { arm, label: armLabel(arm), reason, key }
}

/** 回填结果：win=true 表示这个动作之后那一轮正常了。 */
export function record(home = dshHome(), { key = '', arm = '', win = false } = {}) {
  if (!key || !arm) return null
  const state = readPolicy(home)
  const row = state.table[key] || {}
  const stat = row[arm] || { n: 0, win: 0 }
  row[arm] = { n: (Number(stat.n) || 0) + 1, win: (Number(stat.win) || 0) + (win ? 1 : 0) }
  state.table[key] = { ...row, at: Date.now() }
  state.last = { key, arm, win, at: Date.now() }
  savePolicy(home, state)
  return row[arm]
}

// ---------- 待生效动作：写入 → 下一轮组装时消费 ----------

export function pendingPath(home = dshHome()) {
  return path.join(purgeDir(home || dshHome()), 'policy-pending.json')
}

export function writePending(home = dshHome(), payload = {}) {
  const file = pendingPath(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeJson(file, { ...payload, at: Date.now() })
  return file
}

/** 读待生效动作；超过 TTL 视为过期（避免几天后突然冒出来干预）。 */
export function readPending(home = dshHome(), now = Date.now()) {
  const raw = readJson(pendingPath(home), null)
  if (!raw || !raw.arm) return null
  if (Number(raw.at) && now - Number(raw.at) > POLICY_DEFAULTS.ttlMs) return null
  return raw
}

export function clearPending(home = dshHome()) {
  try { fs.rmSync(pendingPath(home), { force: true }) } catch { /* 没有就算了 */ }
}

/** 动作在提示里的具体落点。空串 = 这个动作不需要改提示。 */
export function armInjectText(arm = '') {
  if (arm === 'format:lock') {
    return '## 本轮格式\n输出格式：第一行给结论；随后编号步骤（含命令/参数）；解释放最后，不超过三句。'
  }
  if (arm === 'decompose') {
    return '## 本轮做法\n先只做第 1 步：给出最小可运行版本与验收命令；跑通后再要第 2 步。'
  }
  return ''
}

/** 动作对 KB 条数的调整（hint:kb 多带一条）。 */
export function hintLimit(arm = '', base = 2) {
  return arm === 'hint:kb' ? Math.min(3, base + 1) : base
}

// ---------- 决策日志（面板可查：插件到底在学什么、怎么决定） ----------

export function logDecision(home = dshHome(), entry = {}) {
  const file = policyLogPath(home)
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry })
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let lines = []
    try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) } catch { lines = [] }
    lines.push(line)
    if (lines.length > POLICY_DEFAULTS.logMax) lines = lines.slice(-POLICY_DEFAULTS.logMax)
    fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

export function readDecisions(home = dshHome(), limit = 10) {
  try {
    const lines = fs.readFileSync(policyLogPath(home), 'utf8').split('\n').filter(Boolean)
    return lines.slice(-limit).map((line) => {
      try { return JSON.parse(line) } catch { return null }
    }).filter(Boolean)
  } catch {
    return []
  }
}

export function summarizePolicy(home = dshHome()) {
  const { table } = readPolicy(home)
  const keys = Object.keys(table)
  let arms = 0
  let n = 0
  let win = 0
  for (const key of keys) {
    for (const [arm, stat] of Object.entries(table[key])) {
      if (arm === 'at') continue
      arms += 1
      n += Number(stat?.n) || 0
      win += Number(stat?.win) || 0
    }
  }
  const recent = readDecisions(home, 1)[0] || null
  return { keys: keys.length, arms, n, win, rate: n ? win / n : 0, recent }
}

// ---------- 挂载：回合结束判定 + 决策 + 记账 ----------

/**
 * @param {{home:string, config?:any, warn?:Function, host?:{on:Function}}} deps
 */
export function installPolicy(ctx, deps = {}) {
  const home = deps.home || dshHome()
  const cfg = { ...POLICY_DEFAULTS, ...(deps.config?.policy || {}) }
  const warn = typeof deps.warn === 'function' ? deps.warn : () => {}
  if (cfg.enabled === false) return { dispose() {} }
  const on = ctx?.on || deps.host?.on
  if (typeof on !== 'function') return { dispose() {} }
  let lastArm = null

  const handler = (payload) => {
    try {
      const agent = payload?.agent || payload?.turn?.agent || payload
      const events = sessionEventsOf(agent) || []
      const assistant = lastAssistantText(events)
      const refusal = looksLikeModelRefusal(assistant)
      const human = lastHumanText(events)
      const context = human ? contextOf(home, human) : ''
      const model = String(agent?.model?.name || agent?.model || deps.modelOf?.() || '')
      const outcome = classifyOutcome({ refusal, assistantText: assistant })
      const hints = takeKbHints()

      // KB 自动记账：这一轮注入过的条目，按结果记 helped/failed
      if (hints.length) for (const id of hints) recordKb(home, id, outcome.ok ? 'helped' : 'failed')

      if (outcome.ok) {
        if (lastArm) { record(home, { ...lastArm, win: true }); logDecision(home, { kind: 'ok', arm: lastArm.arm, win: true }) }
        lastArm = null
        return
      }
      if (lastArm) record(home, { ...lastArm, win: false })
      const decision = decide(home, { kind: outcome.kind, context, model })
      if (!decision) return
      writePending(home, decision)
      if (decision.arm === 'pressure:up') {
        try { bumpPressure(home, context || 'default', 'fail') } catch { /* 压制层不可用时只留决策 */ }
      }
      lastArm = { key: decision.key, arm: decision.arm }
      logDecision(home, { kind: outcome.kind, arm: decision.arm, context, model, win: null })
    } catch (error) {
      warn(`自主决策失败：${error?.message || error}`)
    }
  }

  const dispose = (() => {
    try {
      const off = on('status', handler) ?? on('agent/status', handler)
      return typeof off === 'function' ? off : () => {}
    } catch {
      return () => {}
    }
  })()
  return { handler, dispose }
}

// ---------- KB 注入记账（assemble 写、policy 收） ----------

let lastHints = []
export function setKbHints(ids) {
  lastHints = Array.isArray(ids) ? ids.slice(0, 5) : []
  return lastHints
}
export function takeKbHints() {
  const out = lastHints
  lastHints = []
  return out
}

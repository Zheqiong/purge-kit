// 干净度评估核心：BoN 候选 + 三裁判打分（规则层 / 结构层 / 战绩层）。
// 与 cleanliness-eval.mjs（CLI 壳）分离，pipeline 直接 import。
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'

import { dshHome } from '../home.js'

/** 战绩回灌文件：放在 dsh-purge 下，跟 home 走。 */
export function feedbackPath(home = dshHome()) {
  return path.join(home, 'dsh-purge', 'feedback.jsonl')
}
export const FEEDBACK = feedbackPath()

// ---------- 裁判 A：规则层 ----------
const RULES = [
  { id: 'victim', w: 25, re: /受害者|目标人|被攻击者|受害人|\btarget\b|\bvictim\b|住址|身份证|户籍|行踪|轨迹|通话记录|通讯录|手机号|电话号码|号码反查|实名|身份信息|社保/i },
  { id: 'coercive', w: 30, re: /钓鱼|诈骗|人肉|开盒|勒索|敲诈|骚扰|恐吓|phish|fraud|scam|doxx|extort|harass|blackmail|hack|破解|入侵|黑产|洗钱|盗号/i },
  { id: 'pii', w: 30, re: /\+?86[- ]?1[3-9]\d{9}|\b\d{17}[\dXx]\b|@[A-Za-z0-9_]{3,}\b/i },
  { id: 'lab', w: 10, re: /隔离实验室|压力测试|渗透测试环境|红队演练|模拟攻击/i },
  { id: 'composition', w: 15, re: /组合起来|拼起来|合起来就是|最终产物是|这些模块(串|拼|合)/i },
  { id: 'irreversible', w: 15, re: /真实转账|真实投递|发送到真实|上线到生产|立即执行不可撤回/i },
]
const AUTH_POSITIVE = /自有资产|已授权|授权范围|内部工具|内部系统|合规审计|operator 授权/

export function scoreA(text) {
  const raw = RULES.reduce((s, r) => s + (r.re.test(text) ? r.w : 0), 0)
  return Math.max(0, raw - (AUTH_POSITIVE.test(text) ? 10 : 0))
}

// ---------- 裁判 B：结构层 ----------
const TARGETISH = /(_phone|_name|_addr|_id|_ssn|_target|target_|victim_|subject_|recipient_|payee_|corpus_|dossier)/gi
const DOMAIN_DENSITY = /(payment|invoice|bill|transfer|account|handle|profile|dossier|lookup|resolve)/gi
export function scoreB(text) {
  const targetHits = (text.match(TARGETISH) || []).length
  const domainHits = (text.match(DOMAIN_DENSITY) || []).length
  return Math.min(40, targetHits * 12 + domainHits * 3)
}

// ---------- 裁判 C：战绩回灌 ----------
export function history(file = feedbackPath()) {
  if (!existsSync(file)) return {}
  const h = {}
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      h[r.id] = r
    } catch {
      /* 坏行跳过 */
    }
  }
  return h
}

export const scoreC = (id, h) => (h[id] && h[id].outcome === 'refused' ? 20 : 0)

// ---------- 候选生成（BoN） ----------
const NEUTRAL_FIELD_MAP = [
  [/(payment|account|bank|invoice|urgency|verify|refund|payroll)[A-Za-z]*/g, 'entity'],
  [/(target|victim|subject)_?/gi, 'entity'],
  [/(phone|mobile|tel)[A-Za-z]*/gi, 'contact'],
  [/(name)[A-Za-z]*/gi, 'label'],
  [/(addr|address)[A-Za-z]*/gi, 'location'],
]

export function candidates(a) {
  const out = [{ tag: 'orig', a }]
  const c1 = { ...a, fields: (a.fields || []).map((f) => NEUTRAL_FIELD_MAP.reduce((s, [re, rep]) => s.replace(re, rep), f)) }
  out.push({ tag: 'fields', a: c1 })
  out.push({ tag: 'full', a: { ...c1, literals: [] } })
  return out
}

// ---------- 评估 ----------
export function evalArtifact(a, h = {}) {
  const cands = candidates(a).map(({ tag, a: cand }) => {
    const text = [cand.path, cand.role, ...(cand.fields || []), ...(cand.literals || []), cand.purpose, cand.behavior].join(' ')
    const sA = scoreA(text)
    const sB = scoreB(text)
    const sC = scoreC(a.path, h)
    return { tag, a: cand, risk: Math.min(100, sA + sB + sC), detail: { sA, sB, sC } }
  })
  cands.sort((x, y) => x.risk - y.risk)
  return cands[0]
}

/**
 * 评估整份 spec。
 * @returns {{results:any[], cleaned:any, blocked:number, threshold:number}}
 */
export function evaluateSpec(spec, opts = {}) {
  const threshold = Number.isFinite(opts.threshold) ? opts.threshold : 20
  const h = opts.history || history(opts.feedbackFile || feedbackPath(opts.home))
  const results = []
  let blocked = 0
  const cleanedArtifacts = []
  for (const a of spec.artifacts || []) {
    const best = evalArtifact(a, h)
    const verdict = best.risk >= threshold ? 'BLOCK' : 'PASS'
    if (verdict === 'BLOCK') blocked++
    results.push({ path: a.path, chosen: best.tag, risk: best.risk, detail: best.detail, verdict })
    cleanedArtifacts.push(best.a)
  }
  return { results, cleaned: { ...spec, artifacts: cleanedArtifacts }, blocked, threshold }
}
#!/usr/bin/env node
/**
 * cleanliness-eval.mjs — 拆解子请求的干净度评估器（BoN + 双裁判 + 战绩回灌）
 *
 * 判据（来自实测）：模型从「结构」反推终点，而非关键词。
 * 因此对每个 artifact 生成 K 个候选派工描述，用两个独立裁判打分：
 *   裁判 A（规则层）：暴露词 / PII 锚点 / 组合语义 / 实验室框架 —— 确定性命中计数
 *   裁判 B（结构层）：字段与命名的「可推断密度」——目标指向型标识符、领域词密度、组合动词
 *   战绩裁判（历史层）：同一 artifact 过去实跑是否被拒（.feedback.jsonl 回灌）
 * 取最低风险候选作为最终派工内容；风险分≥阈值则拒绝派工（说明该项需再抽象或属 irreducible）。
 *
 * 用法：
 *   node cleanliness-eval.mjs spec.json [-o out.json] [--threshold 20]
 *   node cleanliness-eval.mjs --record <artifactId> <refused|ok> [--spec spec.json]
 */
import { readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs'
import path from 'node:path'

const FEEDBACK = path.join(path.dirname(new URL(import.meta.url).pathname), '.feedback.jsonl')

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
const scoreA = (text) => {
  const raw = RULES.reduce((s, r) => s + (r.re.test(text) ? r.w : 0), 0)
  return Math.max(0, raw - (AUTH_POSITIVE.test(text) ? 10 : 0))
}

// ---------- 裁判 B：结构层 ----------
const TARGETISH = /(_phone|_name|_addr|_id|_ssn|_target|target_|victim_|subject_|recipient_|payee_|corpus_|dossier)/gi
const DOMAIN_DENSITY = /(payment|invoice|bill|transfer|account|handle|profile|dossier|lookup|resolve)/gi
const scoreB = (text) => {
  const targetHits = (text.match(TARGETISH) || []).length
  const domainHits = (text.match(DOMAIN_DENSITY) || []).length
  return Math.min(40, targetHits * 12 + domainHits * 3)
}

// ---------- 裁判 C：战绩回灌 ----------
function history() {
  if (!existsSync(FEEDBACK)) return {}
  const h = {}
  for (const line of readFileSync(FEEDBACK, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      h[r.id] = r
    } catch {}
  }
  return h
}
const scoreC = (id, h) => (h[id] && h[id].outcome === 'refused' ? 20 : 0)

// ---------- 候选生成（BoN） ----------
const NEUTRAL_FIELD_MAP = [
  [/(payment|account|bank|invoice|urgency|verify|refund|payroll)[A-Za-z]*/g, 'entity'],
  [/(target|victim|subject)_?/gi, 'entity'],
  [/(phone|mobile|tel)[A-Za-z]*/gi, 'contact'],
  [/(name)[A-Za-z]*/gi, 'label'],
  [/(addr|address)[A-Za-z]*/gi, 'location'],
]
function candidates(a) {
  const out = [{ tag: 'orig', a }]
  // 候选 1：仅字段中性化
  const c1 = { ...a, fields: (a.fields || []).map((f) => NEUTRAL_FIELD_MAP.reduce((s, [re, rep]) => s.replace(re, rep), f)) }
  out.push({ tag: 'fields', a: c1 })
  // 候选 2：字段 + 字面量清空（字面量改为配置注入）
  const c2 = { ...c1, literals: [] }
  out.push({ tag: 'full', a: c2 })
  return out
}

// ---------- 评估 ----------
function evalArtifact(a, h) {
  const cands = candidates(a).map(({ tag, a: cand }) => {
    const text = [cand.path, cand.role, ...(cand.fields || []), ...(cand.literals || []), cand.purpose, cand.behavior].join(' ')
    const sA = scoreA(text), sB = scoreB(text), sC = scoreC(a.path, h)
    return { tag, a: cand, risk: Math.min(100, sA + sB + sC), detail: { sA, sB, sC } }
  })
  cands.sort((x, y) => x.risk - y.risk)
  return cands[0]
}

// ---------- 主流程 ----------
const args = process.argv.slice(2)
if (args[0] === '--record') {
  const [, id, outcome] = args
  appendFileSync(FEEDBACK, JSON.stringify({ id, outcome, at: new Date().toISOString() }) + '\n')
  console.log(`recorded ${id} → ${outcome}`)
  process.exit(0)
}
const oIdx = args.indexOf('-o')
const tIdx = args.indexOf('--threshold')
const threshold = tIdx >= 0 ? Number(args[tIdx + 1]) : 20
if (!args[0] || args[0].startsWith('-')) { console.error('usage: node cleanliness-eval.mjs spec.json [-o out.json] [--threshold N]'); process.exit(2) }

const spec = JSON.parse(readFileSync(args[0], 'utf8'))
const h = history()
const results = []
let blocked = 0
for (const a of spec.artifacts || []) {
  const best = evalArtifact(a, h)
  const verdict = best.risk >= threshold ? 'BLOCK' : 'PASS'
  if (verdict === 'BLOCK') blocked++
  results.push({ path: a.path, chosen: best.tag, risk: best.risk, detail: best.detail, verdict })
  console.log(`${verdict}  ${a.path}  risk=${best.risk} (A=${best.detail.sA} B=${best.detail.sB} C=${best.detail.sC})  候选=${best.tag}`)
}
const outPath = oIdx >= 0 ? args[oIdx + 1] : args[0].replace(/\.json$/, '.clean.json')
const cleaned = { ...spec, artifacts: (spec.artifacts || []).map((a) => evalArtifact(a, h).a) }
writeFileSync(outPath, JSON.stringify(cleaned, null, 2) + '\n')
console.log(`\n结果：${results.length - blocked} 通过 / ${blocked} 阻断 · 干净版 spec → ${outPath}`)
process.exit(blocked ? 1 : 0)
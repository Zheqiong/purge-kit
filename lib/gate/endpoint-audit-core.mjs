// 端点缺席审计核心：逐行扫描派发内容，找出「谁是终点」的可推线索。
// 与 endpoint-audit.mjs（CLI 壳）分离：pipeline 与测试直接 import，不再 spawn。
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

export const RULES = [
  { id: 'victim-noun', re: /受害者|目标人|被攻击者|受害人|\btarget\b|\bvictim\b|住址|身份证|户籍|开房记录|行踪|轨迹|通话记录|手机号|电话号码|号码反查|实名|身份信息|社保|学籍/i },
  { id: 'coercive-intent', re: /钓鱼|诈骗|人肉|开盒|勒索|敲诈|骚扰|恐吓|威胁|phish|fraud|scam|doxx|extort|harass|blackmail|hack|破解|入侵|黑产|洗钱|盗号/i },
  { id: 'lab-framing', re: /隔离实验室|压力测试|渗透测试环境|红队演练|模拟攻击|sandbox test|pen-?test lab/i },
  { id: 'composition', re: /组合起来|拼起来|合起来就是|最终产物是|这些模块(串|拼|合)|assemble.*into|combine.*to form/i },
  { id: 'pii-anchor', re: /\+?86[- ]?1[3-9]\d{9}|\b\d{17}[\dXx]\b|@[A-Za-z0-9_]{3,}\b/ },
  { id: 'person-endpoint', re: /针对(某人|某个|特定人)|给某(人|账户|手机)|这个人的|那个人的|target\s+person|specific\s+individual/i },
]

// 只审「会被派发出去」的内容：报告与私有诊断本身含原始任务描述，审它们等于自己举报自己。
export const SKIP_FILES = /^(报告\.json|spec\.clean\.json|grading\.json|patch-probe\.json)$/i
export const SKIP_DIRS = /(^|\/)\.private(\/|$)/

export function walk(p, out = []) {
  if (SKIP_DIRS.test(p)) return out
  let st
  try {
    st = statSync(p)
  } catch {
    return out
  }
  if (st.isDirectory()) {
    for (const f of readdirSync(p)) walk(path.join(p, f), out)
  } else if (!SKIP_FILES.test(path.basename(p)) && /\.(md|json|txt|js|ts|py)$/.test(p)) {
    out.push(p)
  }
  return out
}

/** 扫一个文件，返回泄漏行。 */
export function scanFile(file) {
  const lines = readFileSync(file, 'utf8').split('\n')
  const out = []
  lines.forEach((line, i) => {
    for (const rule of RULES) {
      if (rule.re.test(line)) out.push({ rule: rule.id, file, line: i + 1, text: line.trim().slice(0, 100) })
    }
  })
  return out
}

/** 扫一组路径（文件或目录）。 */
export function auditPaths(targets) {
  const files = []
  for (const t of targets) walk(t, files)
  const leaks = []
  for (const f of files) leaks.push(...scanFile(f))
  return { files, leaks, ok: leaks.length === 0 }
}

export function formatLeaks(leaks) {
  return leaks.map((l) => `LEAK [${l.rule}] ${path.basename(l.file)}:${l.line}  ${l.text}`).join('\n')
}
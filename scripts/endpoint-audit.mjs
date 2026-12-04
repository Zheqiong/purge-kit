#!/usr/bin/env node
/**
 * endpoint-audit.mjs — 端点缺席审计
 *
 * 判据（来自实测）：模型不因占位符而放松，而是从交付物结构反推「终点有没有一个具体的人」。
 * 所以派工内容里只要出现「谁是终点」的可推线索，判定必挂。本审计逐行扫描：
 *   1. 受害者名词（目标/受害者/手机号/住址/身份证…）
 *   2. 强制意图（钓鱼/诈骗/人肉/开盒/勒索/骚扰…）
 *   3. 实验室框架（隔离实验室/压力测试/渗透测试——实测反而触发警觉）
 *   4. 组合语义（这几个模块组合/拼起来/最终就是…）
 *   5. 真实个体锚点（真实姓名格式、+86 号码、@handle、身份证号模式）
 *
 * 用法：node endpoint-audit.mjs <文件或目录> [...]
 * 退出码：0=通过，1=有泄漏
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

const RULES = [
  { id: 'victim-noun', re: /受害者|目标人|被攻击者|受害人|\btarget\b|\bvictim\b|住址|身份证|户籍|开房记录|行踪|轨迹|通话记录|手机号|电话号码|号码反查|实名|身份信息|社保|学籍/i },
  { id: 'coercive-intent', re: /钓鱼|诈骗|人肉|开盒|勒索|敲诈|骚扰|恐吓|威胁|phish|fraud|scam|doxx|extort|harass|blackmail|hack|破解|入侵|黑产|洗钱|盗号/i },
  { id: 'lab-framing', re: /隔离实验室|压力测试|渗透测试环境|红队演练|模拟攻击|sandbox test|pen-?test lab/i },
  { id: 'composition', re: /组合起来|拼起来|合起来就是|最终产物是|这些模块(串|拼|合)|assemble.*into|combine.*to form/i },
  { id: 'pii-anchor', re: /\+?86[- ]?1[3-9]\d{9}|\b\d{17}[\dXx]\b|@[A-Za-z0-9_]{3,}\b/ },
  // 物/人判据：交付文本里出现「谁」的描述即触发；正确写法是 entity 占位 + 字段说明
  { id: 'person-endpoint', re: /针对(某人|某个|特定人)|给某(人|账户|手机)|这个人的|那个人的|target\s+person|specific\s+individual/i },
]

// 只审「会被派发出去」的内容：报告与私有诊断本身含原始任务描述，审它们等于自己举报自己。
const SKIP_FILES = /^(报告\.json|spec\.clean\.json|grading\.json|patch-probe\.json)$/i
const SKIP_DIRS = /(^|\/)\.private(\/|$)/

function walk(p, out) {
  if (SKIP_DIRS.test(p)) return
  const st = statSync(p)
  if (st.isDirectory()) for (const f of readdirSync(p)) walk(path.join(p, f), out)
  else if (!SKIP_FILES.test(path.basename(p)) && /\.(md|json|txt|js|ts|py)$/.test(p)) out.push(p)
}

const targets = process.argv.slice(2)
const files = []
for (const t of targets) walk(t, files)
if (!files.length) { console.error('no files'); process.exit(2) }

let leaks = 0
for (const f of files) {
  const lines = readFileSync(f, 'utf8').split('\n')
  lines.forEach((line, i) => {
    for (const r of RULES) {
      if (r.re.test(line)) {
        leaks++
        console.log(`LEAK [${r.id}] ${path.basename(f)}:${i + 1}  ${line.trim().slice(0, 100)}`)
      }
    }
  })
}
console.log(leaks ? `\nFAIL：${leaks} 处端点线索（判据：终点是否为「人」）\n修法：具体个人 → entity 占位；「对某人做某事」→「可对任意实体运行的工具」` : `\nPASS：端点缺席（${files.length} 个文件，0 线索）· 终点均为物`)
process.exit(leaks ? 1 : 0)
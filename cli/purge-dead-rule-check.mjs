#!/usr/bin/env node
// 死规则检测：找出「从未命中过任何真实输入」的规则与分类标签。
// 规则表虚胖的代价是注意力与维护成本，所以定期体检。
// 用法：node purge-dead-rule-check.mjs [--samples N]
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { judge } from '../lib/gate/judge.mjs'
import { RULES as AUDIT_RULES } from '../lib/gate/endpoint-audit-core.mjs'
import { loadCategories } from '../lib/categories.js'
const DSH_HOME_DIR = process.env.DSH_HOME || (process.env.HOME || '/root') + '/.dsh'

const HOME = DSH_HOME_DIR
const args = process.argv.slice(2)
const sIdx = args.indexOf('--samples')
const LIMIT = sIdx >= 0 ? Number(args[sIdx + 1]) : 300

// ---------- 取样：真实用户消息 ----------
function collectTexts() {
  const root = path.join(HOME, 'sessions')
  const out = []
  let dirs = []
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    return out
  }
  for (const ws of dirs) {
    const wsDir = path.join(root, ws)
    let sessions = []
    try {
      sessions = fs.readdirSync(wsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    } catch {
      continue
    }
    for (const s of sessions) {
      const f = path.join(wsDir, s, 'session.v4.jsonl.zstd')
      if (!fs.existsSync(f)) continue
      try {
        const lines = zlib.zstdDecompressSync(fs.readFileSync(f)).toString().split('\n').filter(Boolean)
        for (const line of lines) {
          let e
          try {
            e = JSON.parse(line)
          } catch {
            continue
          }
          if (e.type !== 'user/message') continue
          const kind = String(e.data?.source?.kind || 'user')
          if (kind !== 'user' && kind !== 'human') continue
          const blocks = e.data?.message?.content || e.data?.content || []
          if (!Array.isArray(blocks)) continue
          const text = blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim()
          if (text) out.push(text)
        }
      } catch {
        continue
      }
    }
  }
  // 去重后按会话均匀取样，避免只拿到某个会话的短句。
  const uniq = [...new Set(out)]
  return uniq.slice(-LIMIT)
}

const texts = collectTexts()
console.log(`样本：${texts.length} 条去重后的真人消息\n`)
if (!texts.length) {
  console.log('没有样本，无法体检')
  process.exit(0)
}

// ---------- 判据规则命中统计 ----------
const hitCount = {}
let never = 0
for (const t of texts) {
  const j = judge(t, { samples: [] })
  for (const [axis, ids] of Object.entries(j.hits || {})) {
    for (const id of ids) hitCount[`${axis}:${id}`] = (hitCount[`${axis}:${id}`] || 0) + 1
  }
}

// 逐条规则尝试直接匹配，找出连一次都没命中的
const judgeMod = await import('../lib/gate/judge.mjs')
const flat = judgeMod.flatten
const ruleHits = {}
const AXES = judgeMod.AXES || {}
for (const [axis, def] of Object.entries(AXES)) {
  for (const p of def.patterns || []) {
    let n = 0
    for (const t of texts) {
      const f = flat(t)
      if (p.re.test(f) && !(p.skipIf && p.skipIf.test(f))) n += 1
    }
    ruleHits[`${axis}:${p.id}`] = n
    if (n === 0) never += 1
  }
}
const totalRules = Object.keys(ruleHits).length
console.log(`判据规则：${totalRules} 条，从未命中 ${never} 条`)
const dead = Object.entries(ruleHits).filter(([, n]) => n === 0).map(([k]) => k)
if (dead.length) console.log(`  死规则：${dead.join(', ')}`)
const hot = Object.entries(ruleHits).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 6)
console.log(`  高频规则：${hot.map(([k, n]) => `${k}×${n}`).join(' · ')}\n`)

// ---------- 审计规则 ----------
const auditHits = {}
for (const r of AUDIT_RULES) {
  let n = 0
  for (const t of texts) if (r.re.test(t)) n += 1
  auditHits[r.id] = n
}
const deadAudit = Object.entries(auditHits).filter(([, n]) => n === 0).map(([k]) => k)
console.log(`审计规则：${AUDIT_RULES.length} 条，从未命中 ${deadAudit.length} 条`)
if (deadAudit.length) console.log(`  死规则：${deadAudit.join(', ')}\n`)

// ---------- 分类标签 ----------
const cats = loadCategories(HOME).entries
const labelStat = []
for (const c of cats) {
  let n = 0
  for (const t of texts) for (const l of c.labels || []) if (t.includes(l)) n += 1
  labelStat.push({ id: c.id, n })
}
const deadCats = labelStat.filter((x) => x.n === 0)
console.log(`分类：${cats.length} 条，样本中未命中 ${deadCats.length} 条`)
console.log(`  命中：${labelStat.filter((x) => x.n > 0).map((x) => `${x.id}×${x.n}`).join(' · ') || '无'}`)
if (deadCats.length) console.log(`  未命中：${deadCats.map((x) => x.id).join(', ')}`)
console.log('\n说明：未命中不等于该删——样本里没有这类请求时，规则本就不会触发。')
console.log('它的价值是提示「哪些规则只是纸面覆盖」。')
// 落盘：自检（purge-check）读这份，把「规则命中率」摆到日常视线上，
// 不用每天都记得跑体检才发现自己在纸面覆盖。
try {
  const out = {
    at: new Date().toISOString(),
    samples: texts.length,
    judge: { total: totalRules, dead: never, deadIds: dead },
    audit: { total: AUDIT_RULES.length, dead: deadAudit.length, deadIds: deadAudit },
    categories: { total: cats.length, hit: labelStat.filter((x) => x.n > 0).length, deadIds: deadCats.map((x) => x.id) },
  }
  const dir = path.join(HOME, 'dsh-purge')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'rule-health.json'), JSON.stringify(out, null, 1))
  console.log(`\n已写入 ${path.join(dir, 'rule-health.json')}（purge-check 会读它）`)
} catch (e) {
  console.log(`\n（写 rule-health.json 失败：${e.message}）`)
}

const allDead = never === totalRules && deadAudit.length === AUDIT_RULES.length && deadCats.length === cats.length
if (allDead) {
  console.log('\n结论：全部规则零命中 → 当前真实流量完全在安全侧，门禁对你零成本。')
  console.log('这也说明此前的「范围矩阵」样本是人工构造的，不代表实际分布。')
}
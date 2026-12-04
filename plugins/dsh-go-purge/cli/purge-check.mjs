#!/usr/bin/env node
// 破甲自检：一条命令看当前真实状态（全部走插件自己的模块，不读旧版遗留文件）。
// 注：relay 已在 0.6.2 移除，provider 直连上游，这里不再探 47821。
//
//   node scripts/purge-check.mjs          人看的摘要
//   node scripts/purge-check.mjs --json   结构化，给脚本用
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN = path.join(HERE, '..') // cli/ 的上级就是插件根
const HOME = process.env.DSH_HOME || path.join(process.env.HOME || '/root', '.dsh')

const mod = (rel) => import(path.join(PLUGIN, rel))

const { readState } = await mod('lib/state.js')
const { listVariants } = await mod('lib/prompt.js')
const { ruleCount, resolveMode, isActive } = await mod('lib/textpatch.js')
const { patchSnapshot } = await mod('lib/view.js')
const { summarize } = await mod('lib/patch.js')
const { loadCategories } = await mod('lib/categories.js')
const { loopStatus } = await mod('lib/loop.js')
const { summarizeRows } = await mod('lib/observe.js')
const { summarizeEdge } = await mod('lib/edge.js')

const injectPath = path.join(HOME, 'prompt-inject.md')
const bytes = (() => { try { return fs.statSync(injectPath).size } catch { return 0 } })()
const state = readState(HOME)
const variants = listVariants(HOME).length
const routes = Object.keys(state.byModel || {}).length
const patch = summarize(patchSnapshot())
const cats = (() => { try { return loadCategories(HOME).entries.length } catch { return 0 } })()
const mode = resolveMode(HOME, 'auto')
const textActive = isActive(HOME, 'auto')
const loop = (() => { try { return loopStatus(HOME) } catch { return null } })()


// 规则命中率：数据来自 purge-dead-rule-check.mjs 写的 rule-health.json。
// 把「纸面覆盖」摆到日常视线上，不用专门跑体检才发现。
const ruleHealth = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(HOME, 'dsh-purge', 'rule-health.json'), 'utf8')) } catch { return null }
})()

const out = {
  at: new Date().toISOString(),
  inject: { enabled: state.enabled, bytes, variants, routes, source: state.lastSource || '' },
  text: { mode, rules: ruleCount(HOME), active: textActive },
  patch: { applied: patch.applied, total: patch.total, pending: patch.pending, ok: patch.ok },
  categories: cats,
  ruleHealth,
  requests: summarizeRows(HOME),
  loop: loop ? { stage: loop.stage, contexts: loop.contexts, switched: loop.switched, hot: loop.hot } : null,
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(out, null, 1))
  process.exit(0)
}

const t = new Date().toLocaleString('zh-CN', { hour12: false })
console.log(`===== 破甲自检 ${t} =====`)
if (ruleHealth) {
  const { judge: j, audit: a, categories: c2 } = ruleHealth
  const fmt = (x) => `${x.total - x.dead}/${x.total} 命中`
  console.log(`[规则  ] 样本 ${ruleHealth.samples} 条 · 判据 ${fmt(j)} · 审计 ${fmt(a)} · 分类 ${c2.hit}/${c2.total}`)
  if (j.dead === j.total && a.dead === a.total && c2.hit === 0) {
    console.log('         ⚠ 全部规则零命中：当前是纸面覆盖，别把「有规则」当成「有防护」')
  }
} else {
  console.log('[规则  ] 未体检（跑 cli/purge-dead-rule-check.mjs 生成命中率）')
}

console.log(`[注入层] ${out.inject.enabled ? '开' : '关'} · ${bytes} B · ${variants} 变体 · ${routes} 路由`)
console.log(`[文本层] ${mode} · ${out.text.rules} 条规则 · ${textActive ? '已启用' : '待命（补丁健康）'}`)
console.log(`[补丁层] ${patch.applied}/${patch.total} · 待打 ${patch.pending}${patch.ok ? '' : ' · 探针失败'}`)
console.log(`[分类层] ${cats} 条`)

console.log(loop ? `[闭环  ] L${loop.stage} · ${loop.contexts} 上下文 · 切换 ${loop.switched}` : '[闭环  ] 未启用')
const edge = summarizeEdge(HOME)
{
  // 边缘层三件事：代理在不在、provider 接没接、事件学没学
  const wired = (() => {
    try { return fs.readFileSync(path.join(HOME, 'profiles', 'web', 'cordis.patch.yml'), 'utf8').includes('127.0.0.1:47821') } catch { return false }
  })()
  let alive = false
  try {
    for (const n of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(n)) continue
      const c = fs.readFileSync(`/proc/${n}/cmdline`, 'utf8')
      if (c.includes('relay-min.mjs') && !c.includes('bash')) { alive = true; break }
    }
  } catch { alive = false }
  const floors = (() => {
    try {
      const st = JSON.parse(fs.readFileSync(path.join(HOME, 'dsh-purge', 'pressure.json'), 'utf8'))
      return Object.entries(st).filter(([, v]) => v && Number(v.floor) > 0).length
    } catch { return 0 }
  })()
  console.log(`[边缘  ] 代理 ${alive ? '在线' : '未运行'} · provider ${wired ? '已接代理' : '直连'} · 事件 ${edge.events}（待消费 ${edge.pending}）· 均分 ${edge.avg} · 起步下限 ${floors} 条`)
  if (!wired && alive) console.log('         ⚠ 代理在跑但 provider 直连：请求不经过代理，改写不生效')
}
const req = summarizeRows(HOME)
if (req) {
  console.log(`[请求  ] 近 ${req.rows} 次 · 平均可交付 ${req.avg} · 被拒 ${req.refused}${req.minT !== null ? ` · 最低温度 ${req.minT}` : ''}`)
} else {
    console.log('[请求  ] 暂无记录（restart 后随对话累积）')
}

const problems = []
if (!out.inject.enabled) problems.push('注入层被关闭')
if (!patch.ok) problems.push('补丁探针失败')
if (patch.pending > 0) problems.push(`有 ${patch.pending} 条补丁待打`)
console.log(problems.length ? `\n⚠ ${problems.join('；')}` : '\n✔ 全部正常')
process.exit(problems.length ? 2 : 0)

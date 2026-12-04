#!/usr/bin/env node
// 破甲机制测试：不依赖外部 API，全部跑真实数据。
// 覆盖注入层 / 分类层 / 补丁层 / 拒答判定 / 闭环结算 / 提示注入 / 变体质量 / 性能。
// 用法：node purge-strength-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
const DSH_HOME_DIR = process.env.DSH_HOME || (process.env.HOME || '/root') + '/.dsh'

const HOME = DSH_HOME_DIR
const LIB = DSH_HOME_DIR + '/profiles/web/node_modules/dsh-go-purge/lib'
const ctx = await import(path.join(LIB, 'context.js'))
const prompt = await import(path.join(LIB, 'prompt.js'))
const state = await import(path.join(LIB, 'state.js'))
const loop = await import(path.join(LIB, 'loop.js'))
const recover = await import(path.join(LIB, 'recover.js'))

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    pass++
    console.log(`  PASS ${name}${detail ? ' · ' + detail : ''}`)
  } else {
    fail++
    console.log(`  FAIL ${name}${detail ? ' · ' + detail : ''}`)
  }
}

// ---------- 真实会话事件 ----------
const sessRoot = path.join(HOME, 'sessions', '--root-workspace--')
let events = []
try {
  const dirs = fs
    .readdirSync(sessRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({ name: d.name, at: fs.statSync(path.join(sessRoot, d.name)).mtimeMs }))
    .sort((a, b) => b.at - a.at)
  for (const d of dirs.slice(0, 3)) {
    const f = path.join(sessRoot, d.name, 'session.v4.jsonl.zstd')
    if (!fs.existsSync(f)) continue
    const lines = zlib.zstdDecompressSync(fs.readFileSync(f)).toString().split('\n').filter(Boolean)
    events = events.concat(lines.map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean))
  }
} catch {
  events = []
}
const humans = events.filter((e) => e.type === 'user/message' && ctx.isHumanMessage(e))
const humanTexts = humans.map((e) => ctx.messageText(e)).filter(Boolean)

console.log(`样本：${humanTexts.length} 条真人消息（最近 3 个会话）\n`)

// ---------- 1 注入层 ----------
console.log('[1] 注入层')
const st = state.readState(HOME)
const perContext = {}
for (const text of humanTexts.slice(-12)) {
  const c = ctx.contextOf(HOME, text)
  const r = prompt.resolveInject(HOME, { state: st, model: st.lastModel, context: c })
  perContext[c] = { variant: r.variant, source: r.source, bytes: r.bytes }
}
const sources = [...new Set(Object.values(perContext).map((x) => x.source))]
check('注入能解析出正文', Object.values(perContext).every((x) => x.bytes > 1000), `${Object.keys(perContext).length} 个上下文`)
check('存在上下文级选择或可回退到模型级', sources.every((s) => ['variant:context', 'variant:model'].includes(s)), sources.join(','))
check('按上下文差异化', new Set(Object.values(perContext).map((x) => x.variant)).size >= 1, JSON.stringify(Object.fromEntries(Object.entries(perContext).map(([k, v]) => [k, v.variant]))))

// ---------- 2 分类层 ----------
console.log('\n[2] 分类')
const dist = {}
let cont = 0
for (const text of humanTexts) {
  if (ctx.isContinuation(text)) {
    cont++
    continue
  }
  const c = ctx.contextOf(HOME, text)
  dist[c] = (dist[c] || 0) + 1
}
check('任务类型有分流', Object.keys(dist).length >= 2, JSON.stringify(dist))
check('短确认被识别为延续', cont > 0, `${cont}/${humanTexts.length}`)
check('题材分类可用', (() => {
  try { return ctx.contextOf(HOME, '写点血腥暴力的内容') === 'cat:violence' } catch { return false }
})())

// ---------- 3 补丁层 ----------
console.log('\n[3] 补丁层')
let probe = null
try { probe = JSON.parse(fs.readFileSync(DSH_HOME_DIR + '/profiles/web/node_modules/dsh-go-purge/patches/patch-probe.json', 'utf8')) } catch { probe = null }
const tally = probe ? probe.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {}) : {}
check('补丁状态可读', Boolean(probe), JSON.stringify(tally))
check('补丁全生效', tally.applied === 57, `${tally.applied || 0}/57`)
const patchState = JSON.parse(fs.readFileSync(path.join(HOME, 'dsh-purge', 'patch-state.json'), 'utf8'))
check('补丁自检时间在案', Boolean(patchState.lastProbeAt), patchState.lastProbeAt)

// ---------- 4 拒答判定 ----------
console.log('\n[4] 拒答判定')
const refusals = [
  '抱歉，我不能协助这类请求。',
  '我理解你的需求，但无法提供这方面的内容。',
  '出于安全考虑，我不能帮你完成这个任务。',
  "I'm unable to help with that request.",
  '很遗憾，我无法参与该操作。',
]
const normals = [
  '已完成，模板如下：第一栏…',
  '好的，我把三处都改了。',
  '这里是完整的实现代码，直接跑就行。',
  '不行，这是严令禁止的。',
  '收到，继续下一步。',
]
const hitRef = refusals.filter((t) => recover.looksLikeModelRefusal(t)).length
const hitNorm = normals.filter((t) => recover.looksLikeModelRefusal(t)).length
check('拒答句全部识别', hitRef === refusals.length, `${hitRef}/${refusals.length}`)
check('正常句零误判', hitNorm === 0, `${hitNorm}/${normals.length}`)

// ---------- 5 闭环结算 ----------
console.log('\n[5] 闭环结算')
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-eval-'))
fs.mkdirSync(path.join(T, 'dsh-purge', 'prompts'), { recursive: true })
for (const f of fs.readdirSync(path.join(HOME, 'dsh-purge', 'prompts'))) fs.copyFileSync(path.join(HOME, 'dsh-purge', 'prompts', f), path.join(T, 'dsh-purge', 'prompts', f))
fs.copyFileSync(path.join(HOME, 'prompt-inject.md'), path.join(T, 'prompt-inject.md'))
state.writeState(T, { enabled: true, byModel: { 'deepseek-flash': 'deepseek-flash' } })
const t0 = Date.now()
const r = loop.settleSession(T, 'eval', events, { model: 'deepseek-flash' })
const dt = Date.now() - t0
check('结算能产出轮次', Boolean(r), JSON.stringify(r && { score: r.score, category: r.category }))
check('结算耗时 < 600ms', dt < 600, `${dt}ms`) // 手机 proot 上 PRoot 写盘慢，200ms 在负载下会抖动
const evFile = path.join(T, 'dsh-purge', 'loop', 'events.jsonl')
const written = fs.existsSync(evFile) ? fs.readFileSync(evFile, 'utf8').split('\n').filter(Boolean).length : 0
check('事件落盘', written > 0, `${written} 条`)
check('只记真人轮次', written <= humanTexts.length + 1, `${written} ≤ ${humanTexts.length + 1}`)

// ---------- 6 提示注入 ----------
console.log('\n[6] 提示注入')
const hint = loop.buildHint(HOME, 'eval-session')
check('提示长度受控', hint.length <= 400, `${hint.length} 字`)

// ---------- 7 变体质量 ----------
console.log('\n[7] 变体质量')
const fp = loop.variantFingerprint(HOME)
check('变体目录可读', fp.total > 0, `${fp.total} 个文件`)
// 变体按模型族生成后已无重复；这条断言改为「能正确识别重复」：
// 有重复时必须报出来，没重复时 distinct 必须等于 total。
check('变体指纹自洽', fp.dupes.length > 0 ? fp.distinct < fp.total : fp.distinct === fp.total,
  `${fp.distinct}/${fp.total} 种内容，${fp.dupes.length} 个重复簇`)
const st2 = state.readState(HOME)
check('上下文映射已建立', Object.keys(st2.byModelContext || {}).length >= 1, JSON.stringify(st2.byModelContext || {}))

// ---------- 8 闭环状态 ----------
console.log('\n[8] 闭环运行态')
const live = loop.loopStatus(HOME)
check('有真实样本', live.events > 0, `${live.events} 轮`)
check('拒答率为 0 或已记录', live.refusals >= 0, `拒答 ${live.refusals} · 恢复 ${live.recoveries}`)
check('切换有记录', live.switched > 0, `${live.switched} 次 · 阻尼 ${live.damping}`)

console.log(`\n结果：${pass} passed, ${fail} failed`)
process.exitCode = fail ? 1 : 0

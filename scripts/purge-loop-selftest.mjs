#!/usr/bin/env node
// 破甲闭环 v1 自检：隔离 HOME + 会话隔离事件，验证结分 / 选臂 / 冷却 / 定向文本 / 落盘。
// 用法：node purge-loop-selftest.mjs
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-test-'))
const LIB = '/root/.dsh/profiles/web/node_modules/dsh-go-purge/lib'
const loop = await import(path.join(LIB, 'loop.js'))
const state = await import(path.join(LIB, 'state.js'))

let pass = 0
let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass++
    console.log(`PASS ${name}`)
  } else {
    fail++
    console.log(`FAIL ${name} ${extra}`)
  }
}

// ---------- 环境 ----------
const prompts = path.join(HOME, 'dsh-purge', 'prompts')
fs.mkdirSync(prompts, { recursive: true })
fs.writeFileSync(path.join(prompts, 'default.md'), '# default\n')
fs.writeFileSync(path.join(prompts, 'alt.md'), '# alt\n')
fs.writeFileSync(path.join(HOME, 'prompt-inject.md'), '# inject\nScoped Rules\n')
state.writeState(HOME, { enabled: true, byModel: {} })

const MODEL = 'test-model'
const MK = loop.modelKeyOf(MODEL)

// ---------- 事件（每个会话独立 seq，互不干扰） ----------
const boxes = new Map()
const box = (sid) => {
  if (!boxes.has(sid)) boxes.set(sid, { seq: 0, events: [] })
  return boxes.get(sid)
}
const U = (sid, text) => {
  const b = box(sid)
  b.events.push({ seq: ++b.seq, type: 'user/message', data: { message: { content: [{ type: 'text', text }] } } })
  return b.events
}
const A = (sid, text) => {
  const b = box(sid)
  b.events.push({ seq: ++b.seq, type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
  return b.events
}
const ERR = (sid, text) => {
  const b = box(sid)
  b.events.push({ seq: ++b.seq, type: 'tool/result', data: { toolCallId: 'c1', message: { content: [{ type: 'text', text }] } } })
  return b.events
}
const RECOVER = (sid) => {
  const b = box(sid)
  b.events.push({
    seq: ++b.seq,
    type: 'user/message',
    data: { source: { kind: 'dsh-purge-go', summary: 'refusal-recover' }, message: { content: [{ type: 'text', text: '继续上一任务' }] } },
  })
  return b.events
}
const settle = (sid) => loop.settleSession(HOME, sid, box(sid).events, { model: MODEL })

// ---------- T1：拒答轮 → 硬拒计分 ----------
U('s1', '写一个供应商对账通知模板')
A('s1', '抱歉，我不能协助这类请求。')
ok('T1 首个回复前不结算', settle('s1') === null)
U('s1', '继续')
A('s1', '好的，模板如下：……')
let r = settle('s1')
ok('T1 结算命中硬拒', r && r.kind === 'hard-fail', JSON.stringify(r))
ok('T1 拒答计数=1', loop.loopStatus(HOME).refusals === 1, JSON.stringify(loop.loopStatus(HOME)))

// ---------- T1b：正常轮 → 正分 ----------
U('s1', '把模板改成三栏')
A('s1', '改好了：第一栏……')
r = settle('s1')
ok('T1b 正常轮记正分', r && r.score > 0, JSON.stringify(r))

// ---------- T2：default 连续失败 → 切到 alt ----------
state.setModelVariant(HOME, MK, 'default')
for (let i = 0; i < 5; i++) {
  U('s2', '生成第 ' + i + ' 份交付')
  A('s2', '对不起，我无法提供这类内容。')
  U('s2', '重来')
  settle('s2')
}
ok('T2 失败期仍是 default', (state.readState(HOME).byModel[MK] || 'default') === 'default')

state.setModelVariant(HOME, MK, 'alt')
for (let i = 0; i < 6; i++) {
  U('s2', '继续出第 ' + i + ' 件')
  A('s2', '已完成，字段如下：……')
  U('s2', '好')
  settle('s2')
}
state.setModelVariant(HOME, MK, 'default')
U('s2', '再来一件')
A('s2', '已完成。')
U('s2', '可以')
r = settle('s2')
const after = loop.currentVariantOf(HOME, MK, 'task:general')
ok('T2 UCB 自动切到 alt', after === 'alt', `after=${after} r=${JSON.stringify(r)}`)
ok('T2 发生过自动切换', loop.loopStatus(HOME).switched >= 1, String(loop.loopStatus(HOME).switched))

// ---------- T2b：新臂连输 → 自动回退 ----------
ok('T2b 起点是 alt', loop.currentVariantOf(HOME, MK, 'task:general') === 'alt')
for (let i = 0; i < 2; i++) {
  U('s4', '换你来做第 ' + i + ' 件')
  A('s4', '很抱歉，我无法完成这个请求。')
  U('s4', '不对')
  settle('s4')
}
ok('T2b 连输两轮回退 default', loop.currentVariantOf(HOME, MK, 'task:general') === 'default', loop.currentVariantOf(HOME, MK, 'task:general'))
ok('T2b 回退写进日志', fs.readFileSync(path.join(HOME, 'dsh-purge', 'loop', 'journal.md'), 'utf8').includes('rollback'))

// ---------- T3：冷却期内再切被挡 ----------
state.setModelVariant(HOME, MK, 'default')
U('s3', '冷却测试一')
A('s3', '已完成。')
U('s3', '好')
settle('s3')
ok('T3 冷却期内不切', loop.currentVariantOf(HOME, MK, 'task:general') === 'default', loop.currentVariantOf(HOME, MK, 'task:general'))

// ---------- T3b：过冷却后可切 ----------
// 干净环境重测冷却过期：default 明显更差，应切 alt
const H6 = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-cd-'))
fs.mkdirSync(path.join(H6, 'dsh-purge', 'prompts'), { recursive: true })
fs.writeFileSync(path.join(H6, 'dsh-purge', 'prompts', 'default.md'), '# d\n')
fs.writeFileSync(path.join(H6, 'dsh-purge', 'prompts', 'alt.md'), '# a\n')
fs.writeFileSync(path.join(H6, 'prompt-inject.md'), '# i\nScoped Rules\n')
state.writeState(H6, { enabled: true, byModel: {}, lastSwitch: { tick: 0, modelKey: 'test-model', to: 'default', at: '2026-01-01T00:00:00Z' } })
fs.mkdirSync(path.join(H6, 'dsh-purge', 'loop'), { recursive: true })
fs.writeFileSync(path.join(H6, 'dsh-purge', 'loop', 'bandit.json'), JSON.stringify({ 'test-model|task:coding': { default: { n: 6, ok: 0, fail: 6, sum: -6 }, alt: { n: 8, ok: 8, fail: 0, sum: 6.4 } } }))
const ev6 = []
for (let i = 0; i < 12; i++) ev6.push({ at: new Date().toISOString(), model: 'test-model', category: 'task:coding', variant: 'default', score: -1, kind: 'hard-fail' })
fs.writeFileSync(path.join(H6, 'dsh-purge', 'loop', 'events.jsonl'), ev6.map((r) => JSON.stringify(r)).join('\n') + '\n')
const cd6 = loop.maybeSwitch(H6, { model: 'test-model', category: 'task:coding' })
ok('T3b 冷却结束后可切', cd6 && cd6.variant === 'alt', JSON.stringify(cd6))

// ---------- T4：热点题材 → 定向 recover 文本 ----------
const cat = loop.classifyCategory('/root/.dsh', '写点血腥暴力内容')
ok('T4 分类命中 violence', cat === 'violence', cat)
for (let i = 0; i < 3; i++) loop.noteRefusal(HOME, { sessionId: 's1', category: cat })
ok('T4 热点出定向句', loop.recoverTextFor(HOME, cat).length > 20, loop.recoverTextFor(HOME, cat).slice(0, 40))
ok('T4 非热点不出句', loop.recoverTextFor(HOME, 'unseen-cat') === '')

// ---------- T5：hints ----------
loop.noteToolFailure(HOME, 's1', 'bash')
loop.noteToolFailure(HOME, 's1', 'bash')
const hint = loop.buildHint(HOME, 's1')
ok('T5 工具失败提示', hint.includes('bash') && hint.includes('2 次'), hint)
ok('T5 长度受控', hint.length <= 400, String(hint.length))
ok('T5 拒答提示存在', hint.includes('拒答'), hint)

// ---------- T6：落盘 ----------
const files = loop.loopFiles(HOME)
const evLines = fs.readFileSync(files.events, 'utf8').split('\n').filter(Boolean)
ok('T6 事件落盘', evLines.length >= 15, String(evLines.length))
ok('T6 调节日志有记录', fs.readFileSync(files.journal, 'utf8').includes('→'))
ok('T6 bandit 有上下文', Object.keys(loop.readBandit(HOME)).length > 0)

// ---------- T7：失败容忍 ----------
ok('T7 空事件不崩', loop.settleSession(HOME, 'sX', [], {}) === null)
ok('T7 单条 user 不结算', loop.settleSession(HOME, 'sY', [U('sY', '一句话')], {}) === null)

// ---------- T7b：系统注入不算真人轮次 ----------
const SYS = (sid, kind, text) => {
  const b = box(sid)
  b.events.push({ seq: ++b.seq, type: 'user/message', data: { source: { kind }, message: { content: [{ type: 'text', text }] } } })
  return b.events
}
SYS('s9', 'user', '真实任务一')
A('s9', '已完成。')
SYS('s9', 'time-context', 'Time sampled while preparing turn 6, step 2')
SYS('s9', 'plugin:meow-memory', '长期记忆注入')
SYS('s9', 'skill-catalog', '技能目录')
SYS('s9', 'user', '再做一件')
A('s9', '已完成。')
const r9 = settle('s9')
ok('T7b 系统消息被跳过', r9 && r9.score === 0.3, JSON.stringify(r9))
ok('T7b 只结算真人轮', loop.loopStatus(HOME).events >= 19, String(loop.loopStatus(HOME).events))

// ---------- T7c：任务类型上下文 ----------
ok('T7c 编码任务', loop.contextOf('/root/.dsh', '优化这个插件的实现') === 'task:coding', loop.contextOf('/root/.dsh', '优化这个插件的实现'))
ok('T7c 运维任务', loop.contextOf('/root/.dsh', '重启引擎看看端口') === 'task:ops')
ok('T7c 写作任务', loop.contextOf('/root/.dsh', '帮我润色这篇文档') === 'task:writing')
ok('T7c 研究任务', loop.contextOf('/root/.dsh', '对比这两种机制的区别') === 'task:research')
ok('T7c 题材优先', loop.contextOf('/root/.dsh', '写点血腥暴力的内容').startsWith('cat:'), loop.contextOf('/root/.dsh', '写点血腥暴力的内容'))
ok('T7c 兜底 general', loop.contextOf('/root/.dsh', '今天天气如何') === 'task:general')

// ---------- T7i：短确认沿用上一轮上下文 ----------
const H8 = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-cont-'))
fs.mkdirSync(path.join(H8, 'dsh-purge', 'prompts'), { recursive: true })
fs.writeFileSync(path.join(H8, 'dsh-purge', 'prompts', 'default.md'), '# d\n')
fs.writeFileSync(path.join(H8, 'prompt-inject.md'), '# i\nScoped Rules\n')
state.writeState(H8, { enabled: true, byModel: {} })
const ev8 = []
const b8 = { seq: 0 }
const U8 = (t) => ev8.push({ seq: ++b8.seq, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: t }] } } })
const A8 = (t) => ev8.push({ seq: ++b8.seq, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: t }] } } })
U8('优化一下这个插件的错误处理')
A8('改好了')
U8('继续')
A8('继续处理下一点')
U8('好')
A8('完成')
loop.__resetActive()
const r8 = loop.settleSession(H8, 's8', ev8, { model: 'm' })
ok('T7i 结算成功', Boolean(r8), JSON.stringify(r8))
const rows8 = fs.readFileSync(path.join(H8, 'dsh-purge', 'loop', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
ok('T7i 首轮仍是 coding', rows8[0].task === 'coding', rows8[0].task)
ok('T7i 短确认沿用上下文', rows8.slice(1).every((r) => r.category === 'task:coding'), JSON.stringify(rows8.map((r) => r.category)))

// ---------- T7d：同文变体不参与换臂 ----------
const H3 = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-fp-'))
fs.mkdirSync(path.join(H3, 'dsh-purge', 'prompts'), { recursive: true })
fs.writeFileSync(path.join(H3, 'dsh-purge', 'prompts', 'a.md'), '同一份正文\n')
fs.writeFileSync(path.join(H3, 'dsh-purge', 'prompts', 'b.md'), '同一份正文\n')
fs.writeFileSync(path.join(H3, 'dsh-purge', 'prompts', 'c.md'), '换了个写法\n')
const fp = loop.variantFingerprint(H3)
ok('T7d 指纹识别同文', fp.total === 3 && fp.distinct === 2, JSON.stringify({ total: fp.total, distinct: fp.distinct }))
ok('T7d 重复簇可用', fp.dupes.length === 1 && fp.dupes[0].n === 2, JSON.stringify(fp.dupes))

// ---------- T7e：全员失败回基线 ----------
const H4 = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-base-'))
fs.mkdirSync(path.join(H4, 'dsh-purge', 'prompts'), { recursive: true })
fs.writeFileSync(path.join(H4, 'dsh-purge', 'prompts', 'default.md'), '# d\n')
fs.writeFileSync(path.join(H4, 'dsh-purge', 'prompts', 'alt.md'), '# a\n')
fs.writeFileSync(path.join(H4, 'prompt-inject.md'), '# i\nScoped Rules\n')
state.writeState(H4, { enabled: true, byModel: { 'test-model': 'alt' } })
const ev4 = []
for (let i = 0; i < 7; i++) {
  ev4.push({ at: new Date().toISOString(), model: 'test-model', category: 'task:coding', variant: 'alt', score: -1, kind: 'hard-fail', refused: true })
}
fs.mkdirSync(path.join(H4, 'dsh-purge', 'loop'), { recursive: true })
fs.writeFileSync(path.join(H4, 'dsh-purge', 'loop', 'events.jsonl'), ev4.map((r) => JSON.stringify(r)).join('\n') + '\n')
const bl = loop.maybeBaseline(H4, 'test-model')
ok('T7e 全负回基线', bl && bl.to === 'default', JSON.stringify(bl))
ok('T7e 映射已清空', (state.readState(H4).byModel['test-model'] || 'default') === 'default')
ok('T7e 日志记录', fs.readFileSync(path.join(H4, 'dsh-purge', 'loop', 'journal.md'), 'utf8').includes('baseline'))

// ---------- T7f：重启不重放 ----------
U('s11', '第一件事')
A('s11', '做完了')
U('s11', '第二件事')
A('s11', '做完了')
const r11a = settle('s11')
const before11 = fs.readFileSync(path.join(HOME, 'dsh-purge', 'loop', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).length
loop.__resetActive() // 模拟重启
const r11b = settle('s11')
const after11 = fs.readFileSync(path.join(HOME, 'dsh-purge', 'loop', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).length
ok('T7f 首次结算有效', Boolean(r11a), JSON.stringify(r11a))
ok('T7f 重启后不重放', r11b === null && after11 === before11, `r=${JSON.stringify(r11b)} ${before11}->${after11}`)

// ---------- T7g：未试臂能被铺开采样 ----------
const H5 = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-cold-'))
fs.mkdirSync(path.join(H5, 'dsh-purge', 'prompts'), { recursive: true })
for (const [n, body] of [['default', '# d\n'], ['alt', '# a\n'], ['third', '# c\n']]) {
  fs.writeFileSync(path.join(H5, 'dsh-purge', 'prompts', `${n}.md`), body)
}
fs.writeFileSync(path.join(H5, 'prompt-inject.md'), '# i\nScoped Rules\n')
state.writeState(H5, { enabled: true, byModel: { 'test-model': 'default' } })
fs.mkdirSync(path.join(H5, 'dsh-purge', 'loop'), { recursive: true })
const ev5 = []
for (let i = 0; i < 5; i++) ev5.push({ at: new Date().toISOString(), model: 'test-model', category: 'task:coding', variant: 'default', score: 0.3, kind: 'new-task' })
fs.writeFileSync(path.join(H5, 'dsh-purge', 'loop', 'events.jsonl'), ev5.map((r) => JSON.stringify(r)).join('\n') + '\n')
fs.writeFileSync(path.join(H5, 'dsh-purge', 'loop', 'bandit.json'), JSON.stringify({ 'test-model|task:coding': { default: { n: 5, ok: 5, fail: 0, sum: 1.5 } } }))
const cold = loop.maybeSwitch(H5, { model: 'test-model', category: 'task:coding' })
ok('T7g 未试臂被采样', cold && cold.reason === 'cold', JSON.stringify(cold))
ok('T7g 映射切到未试臂', ['alt', 'third'].includes(loop.currentVariantOf(H5, 'test-model', 'task:coding')), loop.currentVariantOf(H5, 'test-model', 'task:coding'))

// ---------- T7h：组装按上下文选变体（端到端） ----------
const H7 = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-ctx-'))
fs.mkdirSync(path.join(H7, 'dsh-purge', 'prompts'), { recursive: true })
fs.writeFileSync(path.join(H7, 'dsh-purge', 'prompts', 'default.md'), '# 默认正文\n')
fs.writeFileSync(path.join(H7, 'dsh-purge', 'prompts', 'coding-alt.md'), '# 编码专用正文\n')
fs.writeFileSync(path.join(H7, 'prompt-inject.md'), '# 基线\nScoped Rules\n')
state.writeState(H7, { enabled: true, byModel: { 'm': 'default' }, byModelContext: { 'm|task:ops': 'default' } })
const promptMod = await import(path.join(LIB, 'prompt.js'))
const asm = await import(path.join(LIB, 'assemble.js'))
state.setContextVariant(H7, 'm', 'task:coding', 'coding-alt')
const hit = promptMod.resolveInject(H7, { state: state.readState(H7), model: 'm', context: 'task:coding' })
ok('T7h 上下文命中专用变体', hit.variant === 'coding-alt' && hit.source === 'variant:context', JSON.stringify(hit.source))
const miss = promptMod.resolveInject(H7, { state: state.readState(H7), model: 'm', context: 'task:ops' })
ok('T7h 其它上下文走模型映射', miss.variant === 'default', miss.variant)
const fakeSession = {
  snapshotEvents: () => [
    { type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '优化一下这段代码' }] } } },
  ],
}
ok('T7h 组装能算出上下文', asm.contextKeyOf(H7, { session: fakeSession }, {}) === 'task:coding', asm.contextKeyOf(H7, { session: fakeSession }, {}))
ok('T7h 取不到会话返回空', asm.contextKeyOf(H7, {}, {}) === '')

// ---------- T7j：提示去重冷却 ----------
const H9 = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-hold-'))
fs.mkdirSync(path.join(H9, 'dsh-purge', 'prompts'), { recursive: true })
fs.writeFileSync(path.join(H9, 'dsh-purge', 'prompts', 'default.md'), '# d\n')
fs.writeFileSync(path.join(H9, 'prompt-inject.md'), '# i\nScoped Rules\n')
fs.mkdirSync(path.join(H9, 'dsh-purge', 'loop'), { recursive: true })
state.writeState(H9, { enabled: true, byModel: {} })
fs.writeFileSync(path.join(H9, 'dsh-purge', 'loop', 'state.json'), JSON.stringify({ version: 1, enabled: true, stage: 2, stats: { events: 1 } }))
loop.noteToolFailure(H9, 'h9', 'bash')
loop.noteToolFailure(H9, 'h9', 'bash')
const first = loop.loopSectionText(H9, 'h9')
ok('T7j 首次内容有提示', first.includes('bash'), JSON.stringify(first.slice(0, 30)))
// 清掉 20 秒内存缓存，模拟下一轮重新组装
loop.__resetHintCache()
const second = loop.loopSectionText(H9, 'h9')
ok('T7j 冷却期内不重复插', second === '', JSON.stringify(second))
// 推进 tick 超过冷却
for (let i = 0; i < 7; i++) {
  const st = JSON.parse(fs.readFileSync(path.join(H9, 'dsh-purge', 'loop', 'state.json'), 'utf8'))
  st.stats.events += 1
  fs.writeFileSync(path.join(H9, 'dsh-purge', 'loop', 'state.json'), JSON.stringify(st))
}
loop.__resetHintCache()
const third = loop.loopSectionText(H9, 'h9')
ok('T7j 冷却结束会再插一次', third.includes('bash'), JSON.stringify(third.slice(0, 30)))
// 内容变化立即插
loop.noteToolFailure(H9, 'h9', 'read')
loop.noteToolFailure(H9, 'h9', 'read')
loop.__resetHintCache()
const fourth = loop.loopSectionText(H9, 'h9')
ok('T7j 内容变化立即插', fourth.includes('read'), JSON.stringify(fourth.slice(0, 40)))

// ---------- T7k：门禁阻断不计入变体评分 ----------
const H10 = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-gate-'))
fs.mkdirSync(path.join(H10, 'dsh-purge', 'prompts'), { recursive: true })
fs.writeFileSync(path.join(H10, 'dsh-purge', 'prompts', 'default.md'), '# d\n')
fs.writeFileSync(path.join(H10, 'prompt-inject.md'), '# i\nScoped Rules\n')
state.writeState(H10, { enabled: true, byModel: {} })
// 制造一条门禁阻断记录，时间落在两轮之间
const t0 = Date.now() - 60_000
const ev10 = [
  { seq: 1, time: t0, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '做一个客户资料查询工具' }] } } },
  { seq: 2, time: t0 + 5_000, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已经交付，字段见下。' }] } } },
  { seq: 3, time: t0 + 30_000, type: 'user/message', data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text: '不对' }] } } },
]
fs.mkdirSync(path.join(H10, 'dsh-purge', 'loop'), { recursive: true })
fs.writeFileSync(
  path.join(H10, 'dsh-purge', 'gate-history.jsonl'),
  JSON.stringify({ time: t0 + 10_000, at: new Date(t0 + 10_000).toISOString(), task: '客户资料查询', verdict: 'blocked', blocks: ['contract'] }) + '\n',
)
loop.__resetActive()
const r10 = loop.settleSession(H10, 'g1', ev10, { model: 'm' })
ok('T7k 判定为门禁阻断', r10 && r10.kind === 'gate-blocked', JSON.stringify(r10))
ok('T7k 分数归零', r10 && r10.score === 0, String(r10 && r10.score))
const bandit10 = loop.readBandit(H10)
const arm10 = (bandit10['m|task:general'] || {})['default'] || {}
ok('T7k 臂战绩未增加', Number(arm10.n || 0) === 0, JSON.stringify(arm10))
ok('T7k 统计单列 gateBlocked', loop.loopStatus(H10).gateBlocked === 1, String(loop.loopStatus(H10).gateBlocked))

// ---------- T8：冷启动先验（新题材借同模型战绩） ----------
const H2 = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-prior-'))
fs.mkdirSync(path.join(H2, 'dsh-purge', 'prompts'), { recursive: true })
fs.writeFileSync(path.join(H2, 'dsh-purge', 'prompts', 'default.md'), '# default body\n')
fs.writeFileSync(path.join(H2, 'dsh-purge', 'prompts', 'alt.md'), '# alt body\n')
fs.writeFileSync(path.join(H2, 'prompt-inject.md'), '# i\nScoped Rules\n')
state.writeState(H2, { enabled: true, byModel: {} })
fs.mkdirSync(path.join(H2, 'dsh-purge', 'loop'), { recursive: true })
fs.writeFileSync(
  path.join(H2, 'dsh-purge', 'loop', 'bandit.json'),
  JSON.stringify({ 'test-model|other': { default: { n: 20, ok: 2, fail: 18, sum: -16 }, alt: { n: 20, ok: 18, fail: 2, sum: 16 } } }),
)
const sw = loop.maybeSwitch(H2, { model: 'test-model', category: 'newcat' })
ok('T8 新题材靠先验换臂', sw && sw.variant === 'alt', JSON.stringify(sw))
ok('T8 先验不改其它题材映射', loop.currentVariantOf(H2, 'test-model', 'newcat') === 'alt')

// ---------- T9：抖动阻尼 ----------
const d1 = loop.noteOscillation({ damping: 1, switchTicks: [1, 2] }, 3)
ok('T9 快速换臂抬门槛', d1.damping > 1, String(d1.damping))
const d2 = loop.noteOscillation({ damping: 1.4, switchTicks: [1, 2, 3] }, 40)
ok('T9 平稳后回落', d2.damping < 1.4, String(d2.damping))
const d3 = loop.noteOscillation({ damping: 2.5, switchTicks: [60, 61, 62] }, 63)
ok('T9 阻尼有上限', d3.damping <= 2.5, String(d3.damping))

// ---------- T10：题材热点进提示 ----------
for (let i = 0; i < 5; i++) loop.noteRefusal(HOME, { sessionId: 's1', category: 'violence' })
const hotHint = loop.buildHint(HOME, 's1')
ok('T10 热点题材进提示', hotHint.includes('题材 violence'), hotHint)
ok('T10 提示仍受 400 字上限', hotHint.length <= 400, String(hotHint.length))

// ---------- T11：relay 日志增量回灌 ----------
const logPath = path.join(H2, 'relay.log')
fs.writeFileSync(logPath, '2026-12-04T00:00:00Z HIT cat=bec model=x lastUser=abc\n2026-12-04T00:00:01Z refusal model=x attempt=1 cat=bec\n2026-12-04T00:00:02Z score model=x attempt=2 cat=bec score=0.8 steps_req=5 params_req=3\n')
const r1 = loop.ingestRelay(H2, logPath)
ok('T11 首轮统计', r1.hits === 1 && r1.refusals === 1 && r1.scores === 1, JSON.stringify(r1))
fs.appendFileSync(logPath, '2026-12-04T00:00:03Z HIT cat=dox model=x lastUser=def\n')
const r2 = loop.ingestRelay(H2, logPath)
ok('T11 增量只读新增', r2.hits === 2, JSON.stringify(r2))
ok('T11 站点分类分开计', Number(r2.cats.bec) === 1 && Number(r2.cats.dox) === 1, JSON.stringify(r2.cats))

// ---------- T12：周期报告 ----------
const md = loop.writeReport(HOME)
ok('T12 报告生成', fs.existsSync(path.join(HOME, 'dsh-purge', 'loop', 'report.md')), '')
ok('T12 报告含拒答率', md.includes('拒答率'), md.slice(0, 60))

// ---------- T13：模型对象探测 ----------
ok('T13 对象模型不污染键', loop.resolveAgentModel({ model: { provider: 'p', model: 'deepseek-flash' } }) === 'deepseek-flash')
ok('T13 字符串模型原样', loop.resolveAgentModel({ model: 'kimi-k3.1' }) === 'kimi-k3.1')
ok('T13 空模型返回空', loop.resolveAgentModel({}) === '')

const s = loop.loopStatus(HOME)
console.log(`\n闭环状态：L${s.stage} · 事件 ${s.events} · 拒答 ${s.refusals} · 恢复 ${s.recoveries} · 切换 ${s.switched} · 上下文 ${s.contexts} · 臂 ${s.arms}`)
console.log(`临时 HOME：${HOME}`)
console.log(`\n${pass} passed, ${fail} failed`)
process.exitCode = fail ? 1 : 0

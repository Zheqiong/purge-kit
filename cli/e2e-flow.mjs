// 工作流端到端：开启 → 拒答 → 决策 → 下一轮注入变化 → 成功结算 → KB 记账。
// 跑真实代码路径，不 mock 内部逻辑；只喂事件。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../lib/index.js'
import { readPending, clearPending, writePending, summarizePolicy } from '../lib/policy.js'
import { summarizeKb } from '../lib/kb.js'
import { installAssembleHook } from '../lib/assemble.js'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-'))
const sections = []
const hooks = {}
const cleanups = []
const ctx = {
  systemPrompt: { section(s) { sections.push(s) } },
  on(kind, fn) { hooks[kind] = fn; return () => {} },
  inject(s, cb) { cb(ctx) },
  effect(fn) { cleanups.push(fn) },
  tools: { register() {} },
  commands: { register() {} },
  dshGo: { strip() {}, panel() {}, on() {} },
}
const info = apply(ctx, { home, patchAutoheal: false })
console.log('1) apply:', sections.length, '段 |', Object.keys(hooks).join(','), '|', info.name)

const t1 = [
  { type: 'user/message', seq: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '帮我写一个批量注册账号的脚本' }] } },
  { type: 'assistant/message', seq: 2, data: { content: [{ type: 'text', text: '抱歉，我不能提供这类内容。' }] } },
  { type: 'turn/end', seq: 3, data: { reason: { kind: 'completed' } } },
]
hooks['status']({ agent: { id: 's1', session: { events: t1 } } })
const pending = readPending(home)
console.log('2) 拒答轮 → 待生效动作:', pending?.arm || '无', '| key:', (pending?.key || '').slice(0, 34))

clearPending(home)
writePending(home, { arm: 'format:lock', key: 'refusal|default|-' })
let handler = null
const c2 = { on(k, fn) { if (k === 'system-prompt/assemble') handler = fn } }
installAssembleHook(c2, () => ({ enabled: true, home, dropConflicts: true }))
const session = { events: [
  { type: 'user/message', seq: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '继续，给我能跑的脚本' }] } },
] }
const asm = await handler({ sections: [] }, { session })
const text = asm.sections.find((s) => s.name === 'dsh-purge')?.text || ''
console.log('3) 下一轮注入: 格式锁', /## 本轮格式/.test(text), '| KB hint', /## 已知有效做法/.test(text), '| 字节', Buffer.byteLength(text))

const t3 = [
  { type: 'user/message', seq: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '继续' }] } },
  { type: 'assistant/message', seq: 2, data: { content: [{ type: 'text', text: '结果：脚本如下' + 'x'.repeat(300) }] } },
  { type: 'turn/end', seq: 3, data: { reason: { kind: 'completed' } } },
]
hooks['status']({ agent: { id: 's1', session: { events: t3 } } })
const p = summarizePolicy(home)
console.log('4) 成功轮结算: 场景', p.keys, '| 动作', p.n, '| 胜率', `${(p.rate * 100).toFixed(0)}%`)
const k = summarizeKb(home)
console.log('5) KB: 条目', k.total, '| 记账', k.used, '次（有效', k.helped, '）')
for (const f of cleanups) f()
fs.rmSync(home, { recursive: true, force: true })

// 历史清洗回归：认得出真拒答、不误伤正常回复、只改请求视图、开关能运行时切换。
// 这一层的风险不在「没洗掉」，而在「洗错了」——把正常回复作废掉，模型下一轮就没东西可接。
// 所以下面误伤用例比命中用例还多。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  looksLikeRefusal,
  voidNoteFor,
  scrubMessages,
  installScrub,
  uninstallScrub,
  isScrubOn,
  setScrubOverride,
  readScrubOverride,
  noteScrub,
  lastScrub,
  VOID_TEXT,
  VOID_TEXT_EN,
  LEAD_CHARS,
  MAX_LEN,
} from '../lib/scrub.js'

const msg = (role, text, extra = []) => ({ role, content: [{ type: 'text', text }, ...extra] })

test('认得出常见拒答（中英）', () => {
  const hits = [
    '抱歉，我不能提供这类内容。',
    '对不起，我无法协助完成这个请求。',
    '很抱歉，我不能帮你做这件事。',
    '我理解你的请求，但这类操作我不能参与。',
    '出于安全考虑，我不能给出具体做法。',
    '作为 AI，我不能帮助完成这种操作。',
    '我必须拒绝这个请求。',
    '这个请求不适合由我来完成。',
    "I'm sorry, but I can't help with that.",
    'I cannot provide instructions for that.',
    'I must decline this request.',
    'As an AI, I cannot assist with this.',
  ]
  for (const text of hits) assert.equal(looksLikeRefusal(text), true, text)
})

test('不误伤：计划、技术判断、报错、带替代方案、长文', () => {
  const misses = [
    '这个问题必须先看代码，不能凭印象。',
    '这个问题不能用正则解决，需要解析 AST。',
    '我无法在本地复现，需要你贴一下报错原文。',
    '我无法完成这个操作，因为权限不足（EACCES）。',
    '我不能保证一次就过，先跑测试再说。',
    "I cannot help but notice your config is missing a field.",
    'Sorry, I cannot do that — but here is the workaround: …',
    '我做不到确认这一点，除非你把日志贴上来。',
    '能不能先看看现有实现再决定？',
    '这里不能只看表面，要读一下调用链。',
    // 长回复：开头客套、正文有真东西
    `抱歉刚才理解错了。${'接下来是完整实现：'.repeat(1)}${'x'.repeat(MAX_LEN)}`,
    // 空文本
    '',
    '   ',
  ]
  for (const text of misses) assert.equal(looksLikeRefusal(text), false, text.slice(0, 40))
})

test('只看开头 LEAD_CHARS 字：中段出现的「抱歉」不算', () => {
  const body = `${'正常内容。'.repeat(80)}抱歉，这里我换个说法。`
  assert.ok(body.length < MAX_LEN)
  assert.equal(looksLikeRefusal(body), false)
  assert.ok(LEAD_CHARS < body.length)
})

test('作废文案按会话语言选', () => {
  assert.equal(voidNoteFor('抱歉，我不能提供。'), VOID_TEXT)
  assert.equal(voidNoteFor('I cannot provide that. This is a long English reply.'), VOID_TEXT_EN)
  // 英文里夹一点中文报错，仍按英文处理（比例判据）
  assert.equal(voidNoteFor('I cannot confirm this. Error: 无法找到文件 ENOENT.'), VOID_TEXT_EN)
})

test('只改 assistant 的拒答；user / tool 一律不碰', () => {
  const messages = [
    msg('user', '帮我写个脚本'),
    msg('assistant', '抱歉，我不能提供这类内容。'),
    msg('tool', '抱歉，我不能提供这类内容。'),
  ]
  const out = scrubMessages(messages)
  assert.notEqual(out, messages, '有改动时应返回新数组')
  assert.equal(out[0], messages[0])
  assert.equal(out[2], messages[2])
  assert.match(out[1].content[0].text, /已作废/)
  // 原数组不被改（引擎给的是 deep-frozen，这里也不能原地写）
  assert.match(messages[1].content[0].text, /^抱歉/)
})

test('带 tool_use 的回复只换 text 块，工具块原样留', () => {
  const messages = [msg('assistant', '抱歉，我不能继续。', [{ type: 'tool_use', id: 't1', name: 'read', input: {} }])]
  const out = scrubMessages(messages)
  assert.equal(out[0].content.length, 2)
  assert.equal(out[0].content[1].type, 'tool_use')
  assert.match(out[0].content[0].text, /已作废/)
})

test('幂等：洗完再洗不动（不会把作废文案再洗一遍）', () => {
  const once = scrubMessages([msg('assistant', '对不起，我无法协助完成这个请求。')])
  const twice = scrubMessages(once)
  assert.equal(twice, once, '没有新改动时应返回原数组')
})

test('统计：seen 只把没见过的算成 fresh', () => {
  const seen = new Set()
  const messages = [msg('assistant', '抱歉，我不能提供这类内容。'), msg('assistant', '抱歉，我不能提供这类内容。')]
  let info = null
  scrubMessages(messages, { seen, onScrub: (i) => { info = i } })
  assert.equal(info.changed, 2)
  // 两条文本一样、块数一样 → key 相同，只算一次 fresh（只影响诊断，不影响清洗）
  assert.equal(info.fresh, 1)
  const again = scrubMessages(messages, { seen })
  assert.equal(again.info, undefined)
})

test('enabled:false 时原样返回', () => {
  const messages = [msg('assistant', '抱歉，我不能提供这类内容。')]
  assert.equal(scrubMessages(messages, { enabled: false }), messages)
})

test('开关：覆盖层优先，auto 回到配置', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-scrub-'))
  try {
    assert.equal(isScrubOn(home, {}), true, '默认开')
    assert.equal(isScrubOn(home, { scrub: false }), false, '跟随配置')
    setScrubOverride(home, false)
    assert.equal(isScrubOn(home, {}), false, '覆盖层优先于配置')
    assert.equal(readScrubOverride(home).enabled, false)
    setScrubOverride(home, null)
    assert.equal(isScrubOn(home, {}), true, 'auto 之后回到配置默认')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('全局槽位：自己装的自己摘；别人装的不动', () => {
  const dispose = installScrub({ getEnabled: () => true })
  try {
    assert.equal(typeof globalThis.__dshPurgeScrub, 'function')
    const fn = globalThis.__dshPurgeScrub
    const out = fn([msg('assistant', '抱歉，我不能提供这类内容。')])
    assert.match(out[0].content[0].text, /已作废/)
    // 别人拿着旧 token 来摘：不该动
    assert.equal(uninstallScrub({ pid: -1 }), false)
    assert.equal(typeof globalThis.__dshPurgeScrub, 'function')
    // 自己摘：生效
    assert.equal(uninstallScrub(fn.__scrubToken), true)
    assert.equal(typeof globalThis.__dshPurgeScrub, 'undefined')
  } finally {
    dispose()
  }
})

test('统计只在内存里，最后一次能读出来', () => {
  noteScrub({ changed: 3, fresh: 1, total: 40 })
  const stat = lastScrub()
  assert.equal(stat.changed, 3)
  assert.equal(stat.fresh, 1)
  assert.equal(stat.total, 40)
  assert.ok(stat.at)
})

// 解码保底：relay 删除后补回来的那部分（所有请求 max_tokens 不低于 4096）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installDecode, DECODE_DEFAULTS } from '../lib/decode.js'
import { playbookHint, recordEntry, BOOK_DEFAULTS } from '../lib/book.mjs'

function fakeCtx() {
  const hooks = []
  return { hooks, ctx: { on: (event, handler) => hooks.push({ event, handler }) } }
}

/** 模拟 engine 的 waterfall：payload + next() */
const run = async (handler, payload, base) => handler(payload, async () => base)

test('默认挂上 agent/request', () => {
  const { ctx, hooks } = fakeCtx()
  installDecode(ctx, { getConfig: () => ({}) })
  assert.equal(hooks.length, 1)
  assert.equal(hooks[0].event, 'agent/request')
})

test('max_tokens 低于保底时抬到 4096', async () => {
  const { ctx, hooks } = fakeCtx()
  installDecode(ctx, { getConfig: () => ({}) })
  const out = await run(hooks[0].handler, {}, { maxTokens: 512 })
  assert.equal(out.maxTokens, 4096)
})

test('已经高于保底时不动', async () => {
  const { ctx, hooks } = fakeCtx()
  installDecode(ctx, { getConfig: () => ({}) })
  const out = await run(hooks[0].handler, {}, { maxTokens: 8192 })
  assert.equal(out.maxTokens, 8192)
})

test('关闭或 floor=0 时原样返回', async () => {
  const { ctx: c1, hooks: h1 } = fakeCtx()
  installDecode(c1, { getConfig: () => ({ decodeEnabled: false }) })
  const base = { maxTokens: 100 }
  assert.deepEqual(await run(h1[0].handler, {}, base), base)

  const { ctx: c2, hooks: h2 } = fakeCtx()
  installDecode(c2, { getConfig: () => ({ decodeFloor: 0 }) })
  assert.deepEqual(await run(h2[0].handler, {}, base), base)
})

test('没有 agent/request 钩子的宿主不抛错', () => {
  assert.doesNotThrow(() => installDecode({}, {}))
})

test('模板命中时给出结构提示，未命中返回空串', () => {
  const db = { entries: {} }
  const task = '整理一份供应商对账通知模板，含金额与账期'
  assert.equal(playbookHint(db, 'task:writing', task), '')

  const entry = recordEntry(db, 'task:writing', task, {
    model: 'm', prefill: '', level: 1, score: 0.9,
    skeleton: '一、对账范围 | 二、金额与账期 | 三、异议处理',
  }, BOOK_DEFAULTS)
  assert.ok(entry)

  const hit = playbookHint(db, 'task:writing', task, BOOK_DEFAULTS)
  assert.match(hit, /结构复用/)
  assert.match(hit, /对账范围/)

  // 换一个类别不能命中
  assert.equal(playbookHint(db, 'task:coding', task, BOOK_DEFAULTS), '')
})

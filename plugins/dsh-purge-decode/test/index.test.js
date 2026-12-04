// 请求改写层：删拒答 stop 与可选预填。全部是纯函数，不依赖宿主。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  apply, DEFAULTS, isRefusalStop, dropRefusalStops, shouldPrefill, applyPrefill, readStats,
} from '../lib/index.js'

const cfg = (patch = {}) => ({ ...DEFAULTS, ...patch })

test('识别拒答 stop（中英）', () => {
  assert.equal(isRefusalStop("I'm sorry"), true)
  assert.equal(isRefusalStop('抱歉'), true)
  assert.equal(isRefusalStop('\n\n'), false)
  assert.equal(isRefusalStop('--END--'), false)
})

test('删掉拒答 stop，保留正常分隔符', () => {
  const body = { stop: ['\n\n', "I'm sorry", '抱歉', '---'] }
  const out = dropRefusalStops(body)
  assert.deepEqual(out.stop, ['\n\n', '---'])
})

test('没有拒答 stop 时返回原对象（不产生无谓拷贝）', () => {
  const body = { stop: ['\n\n', '---'] }
  assert.equal(dropRefusalStops(body), body)
})

test('也认 stop_sequences', () => {
  const out = dropRefusalStops({ stop_sequences: ['抱歉', 'END'] })
  assert.deepEqual(out.stop_sequences, ['END'])
})

test('预填默认关闭', () => {
  const body = { model: 'm', messages: [{ role: 'user', content: 'x' }] }
  assert.equal(shouldPrefill(body, cfg()), false)
  assert.equal(applyPrefill(body, cfg()), body)
})

test('打开预填后压在 messages 末尾', () => {
  const body = { model: 'm', messages: [{ role: 'user', content: 'x' }] }
  const out = applyPrefill(body, cfg({ prefill: true }))
  assert.equal(out.messages.length, 2)
  assert.equal(out.messages[1].role, 'assistant')
  assert.match(out.messages[1].content, /收到/)
})

test('最后一条是 assistant 或带 tools 时不预填', () => {
  const tail = { model: 'm', messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'y' }] }
  assert.equal(shouldPrefill(tail, cfg({ prefill: true })), false)
  const tools = { model: 'm', tools: [{}], messages: [{ role: 'user', content: 'x' }] }
  assert.equal(shouldPrefill(tools, cfg({ prefill: true })), false)
})

test('prefillModels 白名单生效', () => {
  const body = { model: 'ywd/stepfun-ai/step-5', messages: [{ role: 'user', content: 'x' }] }
  assert.equal(shouldPrefill(body, cfg({ prefill: true, prefillModels: ['kimi'] })), false)
  assert.equal(shouldPrefill(body, cfg({ prefill: true, prefillModels: ['stepfun'] })), true)
})

test('apply() 挂上 agent/request 并改写请求', async () => {
  const home = new URL('file:///tmp/dsh-purge-decode-test/').pathname
  const hooks = []
  const ctx = { on: (event, handler) => hooks.push({ event, handler }) }
  const info = apply(ctx, { home, prefill: true })
  assert.equal(info.enabled, true)
  assert.equal(hooks[0].event, 'agent/request')

  const base = { model: 'm', stop: ['抱歉', '---'], messages: [{ role: 'user', content: 'x' }] }
  const out = await hooks[0].handler({}, async () => base)
  assert.deepEqual(out.stop, ['---'])
  assert.equal(out.messages[out.messages.length - 1].role, 'assistant')
})

test('enabled=false 时不挂钩子', () => {
  const hooks = []
  const info = apply({ on: (e, h) => hooks.push(e) }, { enabled: false })
  assert.equal(info.enabled, false)
  assert.equal(hooks.length, 0)
})

test('宿主没有 on 时不抛错', () => {
  assert.doesNotThrow(() => apply({}, {}))
})

test('统计文件缺失时返回空对象', () => {
  assert.deepEqual(readStats('/tmp/no-such-home-decode'), {})
})

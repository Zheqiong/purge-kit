// 宿主适配层测试：默认映射等价现有行为，自定义映射能换名，能力探测可降级。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, DEFAULT_HOOKS } from '../lib/host.js'

const fakeCtx = () => {
  const seen = []
  return {
    seen,
    on(name, fn, extra) { seen.push({ name, extra }); return true },
  }
}

test('默认映射等于 DSH 的钩子名', () => {
  const ctx = fakeCtx()
  const host = createHost(ctx)
  host.on('status', () => {})
  host.on('request', () => {})
  assert.equal(ctx.seen[0].name, DEFAULT_HOOKS.status)
  assert.equal(ctx.seen[1].name, DEFAULT_HOOKS.request)
})

test('自定义 hooks 覆盖后按新名字注册', () => {
  const ctx = fakeCtx()
  const host = createHost(ctx, { hooks: { status: 'agent.state.changed', request: 'llm.before' } })
  host.on('status', () => {})
  host.on('request', () => {})
  assert.equal(ctx.seen[0].name, 'agent.state.changed')
  assert.equal(ctx.seen[1].name, 'llm.before')
})

test('ctx 不支持 on 时 on 返回 false 而不是抛错', () => {
  const host = createHost({})
  assert.equal(host.on('status', () => {}), false)
  assert.equal(host.can('status'), false)
})

test('默认 eventsOf 认 snapshotEvents 与 events 两种形态', () => {
  const host = createHost({ on() {} })
  assert.deepEqual(host.eventsOf({ session: { snapshotEvents: () => [1, 2] } }), [1, 2])
  assert.deepEqual(host.eventsOf({ session: { events: [3] } }), [3])
  assert.deepEqual(host.eventsOf({}), [])
  assert.deepEqual(host.eventsOf(null), [])
})

test('自定义 eventsOf 生效（新宿主可换事件来源）', () => {
  const host = createHost({ on() {} }, { eventsOf: () => ['from-elsewhere'] })
  assert.deepEqual(host.eventsOf({}), ['from-elsewhere'])
})

test('sessionIdOf / modelOf 容错', () => {
  const host = createHost({ on() {} })
  assert.equal(host.sessionIdOf({ id: 'a' }), 'a')
  assert.equal(host.sessionIdOf({ session: { id: 'b' } }), 'b')
  assert.equal(host.sessionIdOf(null), '')
  assert.equal(host.modelOf({ model: 'm' }), 'm')
  assert.equal(host.modelOf({ model: { id: 'm2' } }), 'm2')
  assert.equal(host.modelOf({}), '')
})

test('没有 followup 的宿主要明确判定为不可用', () => {
  const host = createHost({ on() {} })
  assert.equal(host.canFollowup({}), false)
  assert.equal(host.followup({}, 'x'), false)
  assert.equal(host.canFollowup({ followup() {} }), true)
  let got = ''
  assert.equal(host.followup({ followup: (m) => { got = m } }, 'hello'), true)
  assert.equal(got, 'hello')
})

test('describe 给出可核对的映射快照', () => {
  const host = createHost({ on() {} }, { home: '/tmp/x', hooks: { status: 's' } })
  const d = host.describe()
  assert.equal(d.hooks.status, 's')
  assert.equal(d.hooks.request, DEFAULT_HOOKS.request)
  assert.equal(d.home, '/tmp/x')
  assert.equal(d.canOn, true)
})

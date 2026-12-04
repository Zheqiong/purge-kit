// 采样参数守卫：任何层想调 temperature / top_p / max_tokens，都必须过 tighten()。
// 这组用例锁死「只收紧、不赋值」——历史上 relay 直接赋值 0.7 把压制档位抹平过。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tighten, readSampleParams, describeParams } from '../lib/params.js'
import { applyPressure } from '../lib/pressure.js'

test('更低温度保留（插件压过的不被抬回）', () => {
  assert.equal(tighten({ temperature: 0.4 }, { temperature: 0.7 }).temperature, 0.4)
})

test('更高温度被压到档位', () => {
  assert.equal(tighten({ temperature: 1.2 }, { temperature: 0.7 }).temperature, 0.7)
})

test('没设温度时用档位', () => {
  assert.equal(tighten({}, { temperature: 0.7 }).temperature, 0.7)
})

test('top_p 同样只降不升', () => {
  assert.equal(tighten({ top_p: 0.88 }, { topP: 0.95 }).top_p, 0.88)
  assert.equal(tighten({ top_p: 0.99 }, { topP: 0.95 }).top_p, 0.95)
})

test('max_tokens 只抬不降（两种拼写都认）', () => {
  assert.equal(tighten({ maxTokens: 8000 }, { maxTokens: 4096 }).maxTokens, 8000)
  assert.equal(tighten({ maxTokens: 512 }, { maxTokens: 4096 }).maxTokens, 4096)
  assert.equal(tighten({ max_tokens: 512 }, { maxTokens: 4096 }).max_tokens, 4096)
  assert.equal(tighten({}, { maxTokens: 4096 }).maxTokens, 4096)
})

test('不改入参，返回新对象', () => {
  const base = { temperature: 0.9 }
  const out = tighten(base, { temperature: 0.6 })
  assert.equal(base.temperature, 0.9)
  assert.notEqual(out, base)
})

test('非法档位直接忽略', () => {
  const out = tighten({ temperature: 0.9 }, { temperature: 'x', maxTokens: -1 })
  assert.equal(out.temperature, 0.9)
  assert.equal(out.max_tokens, undefined)
})

test('压力档位落到请求后，温度只会更低', () => {
  for (const level of [1, 2, 3, 4]) {
    const low = applyPressure({ temperature: 0.3 }, level)
    assert.ok(low.temperature <= 0.3, `L${level} 把 0.3 抬高了`)
    const high = applyPressure({ temperature: 0.95 }, level)
    assert.ok(high.temperature <= 0.95, `L${level} 把 0.95 抬高了`)
  }
})

test('L0 原样返回', () => {
  const base = { temperature: 0.9 }
  assert.deepEqual(applyPressure(base, 0), base)
})

test('读值与描述', () => {
  assert.deepEqual(readSampleParams({ temperature: 0.5, top_p: 0.9, maxTokens: 100 }), {
    temperature: 0.5, top_p: 0.9, max_tokens: 100,
  })
  assert.equal(describeParams({ temperature: 0.5 }), 't=0.5 p=- max=-')
  assert.equal(describeParams(null), 't=- p=- max=-')
})

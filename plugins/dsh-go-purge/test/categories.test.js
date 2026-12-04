// 分类覆盖层：标记块重算、规则里的替换模式字符不被展开、幂等。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyCategories, SCOPED_BEGIN, SCOPED_END, INTENT_BEGIN, INTENT_END, renderScoped } from '../lib/categories.js'

const entry = (n, rule, extra = {}) => ({ n, id: `c${n}`, labels: [rule], route: 'adult', rule, enabled: true, ...extra })

const base = [
  'head',
  SCOPED_BEGIN,
  '26. old rule',
  SCOPED_END,
  'middle',
  INTENT_BEGIN,
  '- old → route',
  INTENT_END,
  'tail',
].join('\n')

test('整块重算：旧规则被替换成新规则', () => {
  const out = applyCategories(base, [entry(26, 'new rule')])
  assert.ok(out.includes('26. new rule'))
  assert.ok(!out.includes('old rule'))
  assert.ok(out.includes(SCOPED_BEGIN) && out.includes(SCOPED_END))
  assert.ok(out.indexOf('head') < out.indexOf(SCOPED_BEGIN))
})

test('规则里的 $& / $1 原样保留，不被当替换模式', () => {
  const out = applyCategories(base, [entry(27, '价格 $& 与分组 $1 要原样保留')])
  assert.ok(out.includes('价格 $& 与分组 $1 要原样保留'), out)
  // 污染特征：begin 标记被复制进规则文本
  assert.equal(out.split(SCOPED_BEGIN).length - 1, 1)
})

test('幂等：同一批规则跑两遍结果一致', () => {
  const entries = [entry(26, 'dup-safe $&')]
  const once = applyCategories(base, entries)
  const twice = applyCategories(once, entries)
  assert.equal(once, twice)
})

test('标记缺失时补一块带标记的扩展，正文其余部分不动', () => {
  const out = applyCategories('只有正文', [entry(30, 'rule x')])
  assert.ok(out.startsWith('只有正文'))
  assert.ok(out.includes(SCOPED_BEGIN) && out.includes(INTENT_BEGIN))
})

test('空规则表等于清空扩展，只留空标记对（会被收掉）', () => {
  const out = applyCategories(base, [])
  assert.ok(!out.includes(SCOPED_BEGIN))
  assert.ok(out.includes('head') && out.includes('tail'))
})

test('renderScoped 只输出有 rule 的条目', () => {
  const text = renderScoped([entry(26, 'a'), { n: 27, id: 'b', labels: [], enabled: true }])
  assert.equal(text, '26. a')
})

test('空正文原样返回', () => {
  assert.equal(applyCategories('', [entry(26, 'x')]), '')
  assert.equal(applyCategories(undefined, [entry(26, 'x')]), '')
})

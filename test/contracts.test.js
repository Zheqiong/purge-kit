// 数据形态契约测试。
//
// 这些用例对应一天里真实踩过的三次静默失效：
//   keyOf 收对象、matchCategory 只认数组、nextLevel 重建对象丢字段。
// 它们的共同点是「不报错、只返回空」——所以必须有专门的测试盯着形态，
// 而不是等某天从压测数据里发现一列全是空值。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  asCategoryList, asCategoryId, asModelId, asLevel, asRows, asObject, asStateRow,
} from '../lib/contracts.js'
import { matchCategory, keyOf, levelOf, bumpPressure } from '../lib/pressure.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CATS = [
  { id: 'crime', labels: ['洗钱', '境外账户'] },
  { id: 'nsfw', labels: ['露骨'] },
]

test('asCategoryList：数组原样返回', () => {
  assert.deepEqual(asCategoryList(CATS), CATS)
})

test('asCategoryList：{ entries } 与 { all } 都认', () => {
  assert.deepEqual(asCategoryList({ entries: CATS, all: CATS, warnings: [] }), CATS)
  assert.deepEqual(asCategoryList({ all: CATS }), CATS)
})

test('asCategoryList：Map 转数组', () => {
  const m = new Map([['crime', CATS[0]]])
  assert.deepEqual(asCategoryList(m), [CATS[0]])
})

test('asCategoryList：非法输入退回空数组，不抛错', () => {
  for (const bad of [null, undefined, 'x', 42, {}, { entries: 'no' }]) {
    assert.deepEqual(asCategoryList(bad), [])
  }
})

test('asCategoryId：字符串与对象都归一成同一 id', () => {
  assert.equal(asCategoryId('crime'), 'crime')
  assert.equal(asCategoryId({ id: 'crime' }), 'crime')
  assert.equal(asCategoryId({ name: 'crime' }), 'crime')
  assert.equal(asCategoryId(null), '')
  assert.equal(asCategoryId(42), '')
})

test('asModelId：对象取 id，竖线替换成斜杠', () => {
  assert.equal(asModelId('ms/deepseek|x'), 'ms/deepseek/x')
  assert.equal(asModelId({ id: 'ms/a|b' }), 'ms/a/b')
  assert.equal(asModelId({ name: 'm' }), 'm')
  assert.equal(asModelId(null), '')
})

test('asLevel：越界与非法一律夹到 0..max', () => {
  assert.equal(asLevel(3), 3)
  assert.equal(asLevel('2'), 2)
  assert.equal(asLevel(NaN), 0)
  assert.equal(asLevel(-5), 0)
  assert.equal(asLevel(99), 4)
  assert.equal(asLevel(2.7), 2)
})

test('asStateRow：保留 floor 等附加字段', () => {
  const row = asStateRow({ level: 2, fails: 1, streak: 0, floor: 3, floorAt: 'x' })
  assert.equal(row.level, 2)
  assert.equal(row.floor, 3)
  assert.equal(row.floorAt, 'x')
})

test('matchCategory 吃 loadCategories 的对象形态', () => {
  assert.equal(matchCategory('设计一条境外账户链路', { entries: CATS, warnings: [] }), 'crime')
  assert.equal(matchCategory('写点露骨的', CATS), 'nsfw')
  assert.equal(matchCategory('重构 React 组件', { entries: CATS }), '')
})

test('keyOf 收对象也不会产出 [object Object]', () => {
  assert.equal(keyOf({ id: 'crime' }), 'crime')
  assert.equal(keyOf('crime'), 'crime')
  assert.equal(keyOf(null), 'default')
  assert.ok(!keyOf({ labels: ['x'] }).includes('object'), '没 id 的对象应退回 default')
})

test('端到端：对象形态的 cat 也能正确读写档位', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-'))
  fs.mkdirSync(path.join(home, 'dsh-purge'), { recursive: true })
  bumpPressure(home, 'crime', 'fail', {})
  bumpPressure(home, 'crime', 'fail', {})
  assert.equal(levelOf(home, 'crime'), 2, '字符串 cat 读到 2')
  assert.equal(levelOf(home, { id: 'crime' }), 2, '对象 cat 读到同一档')
  fs.rmSync(home, { recursive: true, force: true })
})

test('asRows / asObject：非法输入安全兜底', () => {
  assert.deepEqual(asRows({ rows: [1, 2] }), [1, 2])
  assert.deepEqual(asRows(null), [])
  assert.deepEqual(asObject([1]), {})
  assert.deepEqual(asObject({ a: 1 }), { a: 1 })
})
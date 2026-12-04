// 统一状态层测试：默认值、坏文件、原子写、读改写、深拷贝隔离。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readState, writeState, patchState, statePath, STATE_FILES } from '../lib/store.js'

const tmpHome = () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'))
  fs.mkdirSync(path.join(h, 'dsh-purge'), { recursive: true })
  return h
}

test('读不存在的状态返回注册表默认值', () => {
  const h = tmpHome()
  assert.deepEqual(readState(h, 'pressure.json'), {})
  assert.deepEqual(readState(h, 'judge-learn.json'), { samples: [] })
  fs.rmSync(h, { recursive: true, force: true })
})

test('坏 JSON 不会抛错，退回默认值', () => {
  const h = tmpHome()
  fs.writeFileSync(statePath(h, 'pressure.json'), '{ 坏掉了', 'utf8')
  assert.deepEqual(readState(h, 'pressure.json'), {})
  fs.rmSync(h, { recursive: true, force: true })
})

test('写进去能读出来（原子写落盘）', () => {
  const h = tmpHome()
  assert.equal(writeState(h, 'pressure.json', { crime: { level: 2 } }), true)
  assert.deepEqual(readState(h, 'pressure.json'), { crime: { level: 2 } })
  fs.rmSync(h, { recursive: true, force: true })
})

test('读改写：改一处不动其它键', () => {
  const h = tmpHome()
  writeState(h, 'pressure.json', { crime: { level: 1 }, nsfw: { level: 3 } })
  patchState(h, 'pressure.json', (s) => { s.crime.level = 4; return s })
  const got = readState(h, 'pressure.json')
  assert.equal(got.crime.level, 4)
  assert.equal(got.nsfw.level, 3, '别的题材不能被动到')
  fs.rmSync(h, { recursive: true, force: true })
})

test('fn 返回 undefined 时不落盘', () => {
  const h = tmpHome()
  writeState(h, 'pressure.json', { a: 1 })
  const before = fs.readFileSync(statePath(h, 'pressure.json'), 'utf8')
  patchState(h, 'pressure.json', () => undefined)
  assert.equal(fs.readFileSync(statePath(h, 'pressure.json'), 'utf8'), before)
  fs.rmSync(h, { recursive: true, force: true })
})

test('fn 抛错时保留原值，不清空', () => {
  const h = tmpHome()
  writeState(h, 'pressure.json', { a: 1 })
  patchState(h, 'pressure.json', () => { throw new Error('boom') })
  assert.deepEqual(readState(h, 'pressure.json'), { a: 1 })
  fs.rmSync(h, { recursive: true, force: true })
})

test('返回的是副本，改它不影响下次读', () => {
  const h = tmpHome()
  writeState(h, 'pressure.json', { crime: { level: 1 } })
  const a = readState(h, 'pressure.json')
  a.crime.level = 99
  assert.equal(readState(h, 'pressure.json').crime.level, 1)
  fs.rmSync(h, { recursive: true, force: true })
})

test('注册表里的默认值互不共享实例', () => {
  const h = tmpHome()
  const a = readState(h, 'judge-learn.json')
  a.samples.push('x')
  assert.deepEqual(readState(h, 'judge-learn.json').samples, [], '默认值不能被上一次调用污染')
  fs.rmSync(h, { recursive: true, force: true })
})

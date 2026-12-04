// 实时刷新那层的小工具回归：变化要通知、抖要合并、取消后不再通知。
// proot 上 fs.watch 不可靠，实际走的是 fs.watchFile（stat 轮询），所以这里按轮询的节奏等。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { watchFiles } from '../lib/live.js'

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-live-'))
  const file = path.join(dir, 'a.json')
  fs.writeFileSync(file, '{"v":1}')
  return { dir, file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

/** 等到条件成立或超时（轮询间隔给够，别写死 sleep）。 */
async function until(fn, timeoutMs = 2000, stepMs = 25) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (fn()) return true
    await wait(stepMs)
  }
  return false
}

test('文件一变就回调', async () => {
  const { file, cleanup } = fixture()
  let hits = 0
  const stop = watchFiles([file], () => { hits += 1 }, { intervalMs: 50, debounceMs: 0 })
  try {
    fs.writeFileSync(file, '{"v":2}')
    assert.ok(await until(() => hits > 0), '写了文件却没收到通知')
  } finally { stop(); cleanup() }
})

test('连写几次合并成一次（不刷屏）', async () => {
  const { file, cleanup } = fixture()
  let hits = 0
  const stop = watchFiles([file], () => { hits += 1 }, { intervalMs: 50, debounceMs: 150 })
  try {
    for (let i = 0; i < 5; i += 1) { fs.writeFileSync(file, `{"v":${i}}`); await wait(30) }
    assert.ok(await until(() => hits > 0, 2000))
    await wait(400)
    assert.equal(hits, 1, `应该只通知一次，实际 ${hits} 次`)
  } finally { stop(); cleanup() }
})

test('取消之后不再回调', async () => {
  const { file, cleanup } = fixture()
  let hits = 0
  const stop = watchFiles([file], () => { hits += 1 }, { intervalMs: 50, debounceMs: 0 })
  try {
    fs.writeFileSync(file, '{"v":9}')
    assert.ok(await until(() => hits > 0))
    stop()
    const before = hits
    fs.writeFileSync(file, '{"v":10}')
    await wait(400)
    assert.equal(hits, before, '取消监听后还在回调')
  } finally { cleanup() }
})

test('文件不存在也能挂上，之后创建会通知', async () => {
  const { dir, cleanup } = fixture()
  const file = path.join(dir, 'later.json')
  let hits = 0
  const stop = watchFiles([file], () => { hits += 1 }, { intervalMs: 50, debounceMs: 0 })
  try {
    await wait(100)
    fs.writeFileSync(file, '{"v":1}')
    assert.ok(await until(() => hits > 0), '新建文件没收到通知')
  } finally { stop(); cleanup() }
})

test('回调抛错不会把监听带崩', async () => {
  const { file, cleanup } = fixture()
  let calls = 0
  const stop = watchFiles([file], () => { calls += 1; throw new Error('boom') }, { intervalMs: 50, debounceMs: 0 })
  try {
    fs.writeFileSync(file, '{"v":3}')
    assert.ok(await until(() => calls > 0))
    fs.writeFileSync(file, '{"v":4}')
    assert.ok(await until(() => calls > 1), '第一次抛错后监听就死了')
  } finally { stop(); cleanup() }
})

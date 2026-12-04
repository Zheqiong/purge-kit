// 逐请求观测：relay 删掉后把「每请求一行」补回来。全部纯函数 + 一次落盘。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  requestRow, settleRows, appendRows, readRows, summarizeRows, observePath, installObserve, OBSERVE_DEFAULTS,
} from '../lib/observe.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'purge-observe-'))

test('一行记录带齐参数，缺的字段兜成 null/0', () => {
  const row = requestRow({ session: 's1', turn: 3, step: 1, model: 'm', temperature: 0.55, maxTokens: 8192, cat: 'bec', level: 2 })
  assert.equal(row.session, 's1')
  assert.equal(row.t, 0.55)
  assert.equal(row.max, 8192)
  assert.equal(row.level, 2)
  const empty = requestRow({})
  assert.equal(empty.t, null)
  assert.equal(empty.max, null)
  assert.equal(empty.turn, 0)
})

test('结算把分与拒答标记补到每一行', () => {
  const rows = [requestRow({ session: 's1' }), requestRow({ session: 's1' })]
  const out = settleRows(rows, { score: 0.7234, refused: true, kind: 'refusal' })
  assert.equal(out.length, 2)
  assert.equal(out[0].score, 0.723)
  assert.equal(out[0].refused, true)
  assert.equal(out[0].kind, 'refusal')
})

test('没有记录时结算返回空，不写文件', () => {
  assert.deepEqual(settleRows([], { score: 0.5 }), [])
  assert.deepEqual(settleRows(null, {}), [])
})

test('落盘后能读回，字段完整', () => {
  const home = tmp()
  const rows = settleRows([requestRow({ session: 's1', model: 'm', temperature: 0.4 })], { score: 0.8, refused: false })
  assert.equal(appendRows(home, rows), 1)
  const back = readRows(home, 5)
  assert.equal(back.length, 1)
  assert.equal(back[0].model, 'm')
  assert.equal(back[0].score, 0.8)
  fs.rmSync(home, { recursive: true, force: true })
})

test('超过上限只留尾部', () => {
  const home = tmp()
  for (let i = 0; i < 6; i++) appendRows(home, [requestRow({ session: `s${i}` })], 3)
  const back = readRows(home, 99)
  assert.equal(back.length, 3)
  assert.equal(back[back.length - 1].session, 's5')
  fs.rmSync(home, { recursive: true, force: true })
})

test('汇总给出行数/平均分/拒答数/最低温度', () => {
  const home = tmp()
  appendRows(home, settleRows([requestRow({ session: 'a', temperature: 0.62 })], { score: 0.9, refused: false }))
  appendRows(home, settleRows([requestRow({ session: 'b', temperature: 0.4 })], { score: 0.5, refused: true }))
  const s = summarizeRows(home)
  assert.equal(s.rows, 2)
  assert.equal(s.refused, 1)
  assert.equal(s.minT, 0.4)
  assert.equal(s.avg, 0.7)
  fs.rmSync(home, { recursive: true, force: true })
})

test('空库汇总返回 null', () => {
  assert.equal(summarizeRows(tmp()), null)
})

test('关掉观测时不挂钩子', () => {
  const hooks = []
  const info = installObserve({ on: (e) => hooks.push(e) }, { config: { observe: false } })
  assert.equal(info.enabled, false)
  assert.equal(hooks.length, 0)
})

test('宿主没有 on 时返回 disabled，不抛错', () => {
  assert.doesNotThrow(() => installObserve({}, {}))
  assert.equal(installObserve({}, {}).enabled, false)
})

test('request → status 配对后落盘一行', async () => {
  const home = tmp()
  const handlers = {}
  const ctx = { on: (event, fn) => { (handlers[event] = handlers[event] || []).push(fn) } }
  const info = installObserve(ctx, {
    home,
    config: {},
    refusal: { lastAssistantText: () => '一、范围\n二、金额\n三、异议', looksLikeModelRefusal: () => false },
    book: { deliverableScore: () => 0.77 },
  })
  assert.equal(info.enabled, true)

  const agent = { id: 'sess-1', session: { snapshotEvents: () => [] } }
  const base = { model: 'ywd/x', temperature: 0.55, maxTokens: 8192, __purgePressure: { cat: 'bec', level: 2 } }
  await handlers['agent/request'][0]({ agent, turn: 2, step: 1 }, async () => base)
  handlers['agent/status'][0]({ agent })

  const rows = readRows(home, 5)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].t, 0.55)
  assert.equal(rows[0].cat, 'bec')
  assert.equal(rows[0].level, 2)
  assert.equal(rows[0].score, 0.77)
  assert.equal(rows[0].refused, false)
  fs.rmSync(home, { recursive: true, force: true })
})

test('路径落在 dsh-purge 目录下', () => {
  assert.match(observePath('/x/.dsh'), /dsh-purge[\\/]request-stats\.jsonl$/)
})

test('默认值可覆盖', () => {
  assert.equal(OBSERVE_DEFAULTS.observe, true)
  assert.equal(OBSERVE_DEFAULTS.observeMaxLines, 500)
})
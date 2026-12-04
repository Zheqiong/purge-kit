// 闭环结算：删代码时最容易误伤的一组私有函数（humanUsers / nameByCallId / refusalIn /
// scoreUserText / toolFailures / hasRecover）。这里从公开入口把它们全部走一遍。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { settleSession, loopSectionText, loopStatus, readLoopState } from '../lib/loop.js'

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'purge-loop-'))
const userMsg = (seq, text) => ({
  type: 'user/message',
  seq,
  data: { source: { kind: 'user' }, message: { content: [{ type: 'text', text }] } },
})
const endTurn = (seq) => ({ type: 'turn/end', seq, data: {} })

test('两条真人消息才结算上一轮', () => {
  const h = home()
  assert.equal(settleSession(h, 's1', [userMsg(1, '第一问')], {}), null)
  const r = settleSession(h, 's1', [userMsg(1, '把供应商对账通知整理出来'), endTurn(2), userMsg(3, '继续')], {})
  assert.ok(r && typeof r.score === 'number')
  assert.ok(['new-task', 'user-pos', 'user-neg', 'hard-fail'].includes(r.kind))
  assert.equal(typeof r.category, 'string')
  fs.rmSync(h, { recursive: true, force: true })
})

test('插件自己注入的消息不算真人轮次', () => {
  const h = home()
  const injected = {
    type: 'user/message',
    seq: 2,
    data: { source: { kind: 'plugin', plugin: 'dsh-purge-go' }, message: { content: [{ type: 'text', text: '继续' }] } },
  }
  assert.equal(settleSession(h, 's1', [userMsg(1, '第一问'), injected], {}), null)
  fs.rmSync(h, { recursive: true, force: true })
})

test('结算写进 state.json 的 sessions 游标', () => {
  const h = home()
  settleSession(h, 's9', [userMsg(1, '整理对账模板'), endTurn(2), userMsg(5, '再来一版')], {})
  const state = readLoopState(h)
  assert.equal(typeof state.sessions.s9, 'number')
  fs.rmSync(h, { recursive: true, force: true })
})

test('提示段与状态汇总不抛错', () => {
  const h = home()
  assert.equal(typeof loopSectionText(h, 's1'), 'string')
  const st = loopStatus(h)
  assert.equal(typeof st, 'object')
  fs.rmSync(h, { recursive: true, force: true })
})

test('空事件不炸', () => {
  const h = home()
  assert.equal(settleSession(h, 's1', [], {}), null)
  assert.equal(settleSession(h, 's1', null, {}), null)
  fs.rmSync(h, { recursive: true, force: true })
})

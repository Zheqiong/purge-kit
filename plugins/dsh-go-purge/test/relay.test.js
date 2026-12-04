// relay 保活：决策是纯函数，拉起靠后台 interval；这里只测能测的部分。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { keepaliveDecision, relayPids, readKeepaliveState, installRelayKeepalive, backoffMs, relayInUse } from '../lib/relay.js'

test('在线就什么都不做', () => {
  assert.equal(keepaliveDecision({ online: true, pids: [], scriptExists: true }), 'ok')
})

test('掉线且有脚本就拉起', () => {
  assert.equal(keepaliveDecision({ online: false, pids: [], scriptExists: true }), 'start')
})

test('脚本不存在时不乱起，报 missing', () => {
  assert.equal(keepaliveDecision({ online: false, pids: [], scriptExists: false }), 'missing')
})

test('进程在但还没监听：等，不重复起', () => {
  assert.equal(keepaliveDecision({ online: false, pids: [123], scriptExists: true }), 'wait')
})

test('relayPids 不把扫描命令自己算进去', () => {
  const pids = relayPids()
  assert.ok(Array.isArray(pids))
  for (const pid of pids) assert.equal(typeof pid, 'number')
})

test('关掉保活时 install 返回 enabled:false 且不探测', async () => {
  const k = installRelayKeepalive({ home: '/tmp/purge-relay-test-home', config: { relayKeepalive: false } })
  assert.equal(k.enabled, false)
  assert.equal(await k.check(), 'off')
  k.dispose()
})

test('状态文件缺省是空对象', () => {
  assert.deepEqual(readKeepaliveState('/tmp/purge-no-such-home'), {})
})

test('退避按 30s 翻倍，封顶 10 分钟', () => {
  assert.equal(backoffMs(0), 30000)
  assert.equal(backoffMs(1), 60000)
  assert.equal(backoffMs(2), 120000)
  assert.equal(backoffMs(9), 600000)
})

test('没有 provider 指向 relay 时判定为不在用', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-relay-home-'))
  fs.mkdirSync(path.join(home, 'profiles', 'web'), { recursive: true })
  fs.writeFileSync(path.join(home, 'profiles', 'web', 'cordis.patch.yml'), 'baseURL: https://open.example/v1\n')
  assert.equal(relayInUse(home, 47821), false)
  fs.writeFileSync(path.join(home, 'profiles', 'web', 'cordis.patch.yml'), 'baseURL: http://127.0.0.1:47821/v1\n')
  assert.equal(relayInUse(home, 47821), true)
  fs.rmSync(home, { recursive: true, force: true })
})

test('读不到 profile 时按「在用」处理（宁可多拉一次）', () => {
  assert.equal(relayInUse('/tmp/purge-no-such-home-xyz', 47821), true)
})

// 自检层：把「每次出事都要人肉查一遍」的东西收成一张表。
// 这一组测的是判据本身——能不能在相应状态下给出 ok/warn/bad，以及自修只碰该碰的。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runChecks, fixAll, renderSelfcheck, findConflictPlugins } from '../lib/selfcheck.js'

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'purge-sc-'))
const healthy = (h) => ({
  patchSnapshot: () => ({ ok: true }),
  summarize: () => ({ ok: true, applied: 57, total: 57, pending: 0 }),
  relayProbe: async () => true,
  wiringFile: (() => { const f = path.join(h, 'cordis.patch.yml'); fs.writeFileSync(f, 'baseURL: http://127.0.0.1:47821/v1\n'); return f })(),
  listConflicts: () => [],
})

test('全绿时 level=ok，且每层都有结论', async () => {
  const h = home()
  fs.writeFileSync(path.join(h, 'prompt-inject.md'), 'x'.repeat(20_000))
  const r = await runChecks({ home: h, deps: healthy(h) })
  assert.equal(r.level, 'ok')
  assert.equal(r.counts.bad, 0)
  for (const id of ['inject', 'patches', 'relay', 'wiring', 'conflict', 'safemode']) {
    assert.ok(r.items.some((i) => i.id === id), `缺少检查项 ${id}`)
  }
})

test('代理挂掉 → bad 且带 relay 修复动作', async () => {
  const h = home()
  fs.writeFileSync(path.join(h, 'prompt-inject.md'), 'x'.repeat(20_000))
  const deps = { ...healthy(h), relayProbe: async () => false }
  const r = await runChecks({ home: h, deps })
  const relay = r.items.find((i) => i.id === 'relay')
  assert.equal(relay.level, 'bad')
  assert.equal(relay.fix, 'relay')
  assert.equal(r.level, 'bad')
})

test('补丁还有可打条数 → bad 且带 patch 修复动作', async () => {
  const h = home()
  fs.writeFileSync(path.join(h, 'prompt-inject.md'), 'x'.repeat(20_000))
  const deps = { ...healthy(h), summarize: () => ({ ok: true, applied: 40, total: 57, pending: 3 }) }
  const r = await runChecks({ home: h, deps })
  const p = r.items.find((i) => i.id === 'patches')
  assert.equal(p.level, 'bad')
  assert.equal(p.fix, 'patch')
})

test('另一个破甲插件 → bad，但只报告不自动删', async () => {
  const h = home()
  fs.writeFileSync(path.join(h, 'prompt-inject.md'), 'x'.repeat(20_000))
  const deps = { ...healthy(h), listConflicts: () => [{ name: 'dsh-purge-community', version: '1.7.26' }] }
  const r = await runChecks({ home: h, deps })
  const c = r.items.find((i) => i.id === 'conflict')
  assert.equal(c.level, 'bad')
  assert.equal(c.fix, null, '别人的插件不该被自动删')
  assert.match(c.hint || '', /remove dsh-purge-community/)
})

test('自修只调用报告里列出的动作', async () => {
  const h = home()
  fs.writeFileSync(path.join(h, 'prompt-inject.md'), 'x'.repeat(20_000))
  const calls = []
  const deps = {
    ...healthy(h),
    relayProbe: async () => false,
    healNow: () => { calls.push('patch'); return { ok: true, message: 'ok' } },
    ensureRelayMin: async () => { calls.push('relay'); return { ok: true, reason: 'started' } },
    ensureWiring: () => { calls.push('wire'); return { action: 'already' } },
  }
  const r = await runChecks({ home: h, deps })
  await fixAll(r, { home: h, deps })
  assert.deepEqual(calls, ['relay'], '没有待打补丁就不该动补丁层')
})

test('渲染结果包含每一项与提示', async () => {
  const h = home()
  fs.writeFileSync(path.join(h, 'prompt-inject.md'), 'x'.repeat(20_000))
  const r = await runChecks({ home: h, deps: { ...healthy(h), listConflicts: () => [{ name: 'x-purge' }] } })
  const text = renderSelfcheck(r)
  assert.match(text, /自检/)
  assert.match(text, /同名插件/)
  assert.match(text, /→/)
})

test('findConflictPlugins 只看 purge 系且排除自己', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-nm-'))
  for (const n of ['dsh-go-purge', 'dsh-purge-community', 'other-plugin']) {
    fs.mkdirSync(path.join(dir, n), { recursive: true })
    fs.writeFileSync(path.join(dir, n, 'package.json'), JSON.stringify({ name: n, version: '1.0.0' }))
  }
  const found = findConflictPlugins(dir)
  assert.equal(found.length, 1)
  assert.equal(found[0].name, 'dsh-purge-community')
})

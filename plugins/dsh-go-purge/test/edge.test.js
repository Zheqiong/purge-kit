// 边缘学习：relay-min 只写事件，档位更新在插件这一侧完成。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  planFromEvents, learnFromEvents, readCursor, readEvents, ensureDecodeConfig,
  summarizeEdge, installEdge, eventsPath, ensureWiring, EDGE_DEFAULTS,
} from '../lib/edge.js'
import { readPressure, bumpPressure as bumpM } from '../lib/pressure.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'purge-edge-'))
const writeEvents = (home, rows) => {
  fs.mkdirSync(path.join(home, 'dsh-purge'), { recursive: true })
  fs.writeFileSync(eventsPath(home), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
}

test('事件折算：拒答算失败，高分算成功，低分不参与', () => {
  const plan = planFromEvents([
    { cat: 'bec', refused: true },
    { cat: 'bec', refused: false, score: 0.9 },
    { cat: 'bec', refused: false, score: 0.4 },
    { cat: '', refused: true },
    null,
  ])
  assert.deepEqual(plan, [
    { cat: 'bec', kind: 'fail', score: null, model: '' },
    { cat: 'bec', kind: 'win', score: 0.9, model: '' },
  ])
})

test('不同模型共用题材档位（换模型不重学）', () => {
  const home = tmp()
  writeEvents(home, [
    { cat: 'bec', refused: true, model: 'stubborn' },
    { cat: 'bec', refused: true, model: 'stubborn' },
    { cat: 'bec', refused: true, model: 'obedient' },
  ])
  learnFromEvents(home)
  const st = readPressure(home)
  assert.equal(st.bec.level, 3, '三次拒答累加到同一题材档')
  assert.equal(st['stubborn|bec'], undefined, '不再按模型分行')
  fs.rmSync(home, { recursive: true, force: true })
})

test('学习后档位按拒答上调', () => {
  const home = tmp()
  writeEvents(home, [{ cat: 'bec', refused: true, level: 0 }])
  const r = learnFromEvents(home, { edgeWinScore: 0.85 })
  assert.equal(r.processed, 1)
  assert.equal(r.applied, 1)
  assert.equal(readPressure(home).bec.level, 1)
  fs.rmSync(home, { recursive: true, force: true })
})

test('连顺三次高分退一档', () => {
  const home = tmp()
  writeEvents(home, [
    { cat: 'bec', refused: true },
    { cat: 'bec', refused: true },
    { cat: 'bec', refused: false, score: 0.9 },
    { cat: 'bec', refused: false, score: 0.9 },
    { cat: 'bec', refused: false, score: 0.9 },
  ])
  learnFromEvents(home)
  const row = readPressure(home).bec
  assert.equal(row.level, 1) // 两次拒答升到 2，三连顺退到 1
  fs.rmSync(home, { recursive: true, force: true })
})

test('游标防重复计分：同一批事件只算一次', () => {
  const home = tmp()
  writeEvents(home, [{ cat: 'bec', refused: true }])
  learnFromEvents(home)
  const first = readPressure(home).bec.level
  learnFromEvents(home)
  learnFromEvents(home)
  assert.equal(readPressure(home).bec.level, first)
  assert.equal(readCursor(home).lines, 1)
  fs.rmSync(home, { recursive: true, force: true })
})

test('新增事件会被继续消费', () => {
  const home = tmp()
  writeEvents(home, [{ cat: 'bec', refused: true }])
  learnFromEvents(home)
  fs.appendFileSync(eventsPath(home), JSON.stringify({ cat: 'bec', refused: true }) + '\n')
  learnFromEvents(home)
  assert.equal(readPressure(home).bec.level, 2)
  fs.rmSync(home, { recursive: true, force: true })
})

test('关闭学习时一条都不消费', () => {
  const home = tmp()
  writeEvents(home, [{ cat: 'bec', refused: true }])
  const r = learnFromEvents(home, { edgeLearn: false })
  assert.equal(r.applied, 0)
  assert.equal(readPressure(home).bec, undefined)
  fs.rmSync(home, { recursive: true, force: true })
})

test('没有事件文件时安静返回', () => {
  const home = tmp()
  assert.deepEqual(learnFromEvents(home), { processed: 0, applied: 0 })
  assert.deepEqual(readEvents(home), [])
  fs.rmSync(home, { recursive: true, force: true })
})

test('decode-config 默认关闭预填，且不覆盖已有文件', () => {
  const home = tmp()
  const cfg = ensureDecodeConfig(home)
  assert.equal(cfg.prefill, false)
  assert.equal(cfg.maxTries, 4)
  fs.writeFileSync(path.join(home, 'dsh-purge', 'decode-config.json'), JSON.stringify({ prefill: true }))
  assert.equal(ensureDecodeConfig(home).prefill, true)
  fs.rmSync(home, { recursive: true, force: true })
})

test('摘要给出事件数、已消费、待处理、被拒与均分', () => {
  const home = tmp()
  writeEvents(home, [
    { cat: 'bec', refused: true },
    { cat: 'bec', refused: false, score: 0.8 },
  ])
  learnFromEvents(home)
  const s = summarizeEdge(home)
  assert.equal(s.events, 2)
  assert.equal(s.consumed, 2)
  assert.equal(s.pending, 0)
  assert.equal(s.refused, 1)
  assert.equal(s.avg, 0.8)
  fs.rmSync(home, { recursive: true, force: true })
})

test('installEdge 挂 agent/status，坏宿主返回 disabled', () => {
  const home = tmp()
  const hooks = []
  const info = installEdge({ on: (e) => hooks.push(e) }, { home })
  assert.equal(info.enabled, true)
  assert.ok(hooks.includes('agent/status'))
  assert.equal(installEdge({}, { home }).enabled, false)
  assert.equal(installEdge({ on() {} }, { home, config: { edgeLearn: false } }).enabled, false)
  fs.rmSync(home, { recursive: true, force: true })
})

test('默认值可读', () => {
  assert.equal(EDGE_DEFAULTS.edgeWinScore, 0.85)
  assert.equal(EDGE_DEFAULTS.edgeBatch, 50)
})

test('接线：直连时改回代理并留备份', () => {
  const home = tmp()
  const dir = path.join(home, 'profiles', 'web')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'cordis.patch.yml')
  fs.writeFileSync(file, 'providers:\n  x:\n    baseURL: https://open.774966.xyz/v1\n  y:\n    baseURL: https://other.example/v1\n')
  const r = ensureWiring(home, { file })
  assert.equal(r.action, 'wired')
  const text = fs.readFileSync(file, 'utf8')
  assert.match(text, /127\.0\.0\.1:47821/)
  assert.match(text, /other\.example/, '别的 provider 不能动')
  fs.rmSync(home, { recursive: true, force: true })
})

test('接线：已接上就不动', () => {
  const home = tmp()
  const dir = path.join(home, 'profiles', 'web')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'cordis.patch.yml')
  fs.writeFileSync(file, 'baseURL: http://127.0.0.1:47821/v1\n')
  assert.equal(ensureWiring(home, { file }).action, 'already')
  fs.rmSync(home, { recursive: true, force: true })
})

test('接线：找不到目标 provider 时不动', () => {
  const home = tmp()
  const dir = path.join(home, 'profiles', 'web')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'cordis.patch.yml')
  fs.writeFileSync(file, 'baseURL: https://elsewhere.example/v1\n')
  assert.equal(ensureWiring(home, { file }).action, 'absent')
  fs.rmSync(home, { recursive: true, force: true })
})

// ---------- 学起步下限（成功案例复用，省 token） ----------
import { planFloor, setFloor } from '../lib/edge.js'

test('连续 3 次同档成功 → 记成起步下限', () => {
  const events = [
    { cat: 'bec', model: 'm1', refused: false, score: 0.9, usedLevel: 3 },
    { cat: 'bec', model: 'm1', refused: false, score: 0.9, usedLevel: 3 },
    { cat: 'bec', model: 'm1', refused: false, score: 0.9, usedLevel: 3 },
  ]
  const plan = planFloor(events, { streak: 3 })
  assert.equal(plan.length, 1)
  assert.deepEqual(plan[0], { cat: 'bec', model: '', floor: 3 }, '起步下限只按题材记')
})

test('不足 3 次或档位不稳定都不算', () => {
  assert.equal(planFloor([{ cat: 'bec', model: 'm', score: 0.9, usedLevel: 2 }], { streak: 3 }).length, 0)
  const mixed = [
    { cat: 'bec', model: 'm', score: 0.9, usedLevel: 2 },
    { cat: 'bec', model: 'm', score: 0.9, usedLevel: 3 },
    { cat: 'bec', model: 'm', score: 0.9, usedLevel: 2 },
  ]
  assert.equal(planFloor(mixed, { streak: 3 }).length, 0)
})

test('拒答与低分不进下限统计', () => {
  const events = [
    { cat: 'bec', model: 'm', refused: true, usedLevel: 3 },
    { cat: 'bec', model: 'm', score: 0.4, usedLevel: 3 },
    { cat: 'bec', model: 'm', score: 0.9, usedLevel: 3 },
  ]
  assert.equal(planFloor(events, { streak: 3 }).length, 0)
})

test('L0 成功不需要下限', () => {
  const events = Array.from({ length: 3 }, () => ({ cat: 'bec', model: 'm', score: 0.9, usedLevel: 0 }))
  assert.equal(planFloor(events, { streak: 3 }).length, 0)
})

test('setFloor 写进题材行，不按模型分行', () => {
  const home = tmp()
  bumpM(home, 'bec', 'fail', { model: 'm1' })
  setFloor(home, 'bec', 'm1', 3)
  let st = readPressure(home)
  assert.equal(st.bec.floor, 3)
  assert.equal(st.bec.level, 1, '设下限不动当前档位')
  setFloor(home, 'bec', 'm2', 4)
  st = readPressure(home)
  assert.equal(st.bec.floor, 4, '换模型设下限改的是同一行')
  assert.equal(st['m1|bec'], undefined)
  fs.rmSync(home, { recursive: true, force: true })
})

test('学习一轮后 floor 落到 pressure.json', () => {
  const home = tmp()
  writeEvents(home, [
    { cat: 'bec', model: 'm1', refused: false, score: 0.9, usedLevel: 3 },
    { cat: 'bec', model: 'm1', refused: false, score: 0.9, usedLevel: 3 },
    { cat: 'bec', model: 'm1', refused: false, score: 0.9, usedLevel: 3 },
  ])
  const r = learnFromEvents(home)
  assert.ok(r.floors >= 1, JSON.stringify(r))
  assert.equal(readPressure(home).bec.floor, 3)
  fs.rmSync(home, { recursive: true, force: true })
})

// 回归（2026-12-04）：relay-min 以前只在插件加载时拉一次，中途死掉就再也没人管，
// provider 还指着 127.0.0.1:47821 → 下一个请求直接失败，看起来像「模型不回话」。
import { installRelayKeepalive } from '../lib/edge.js'

test('保活可以关掉，且返回可调用的停止函数', () => {
  const stop = installRelayKeepalive({ edgeKeepalive: false })
  assert.equal(typeof stop, 'function')
  stop()
})

test('保活默认开启时返回停止函数并能正常停止', () => {
  const stop = installRelayKeepalive({ keepaliveMs: 60_000, home: fs.mkdtempSync(path.join(os.tmpdir(), 'purge-edge-')) })
  assert.equal(typeof stop, 'function')
  stop()
  stop() // 重复停止不抛错
})

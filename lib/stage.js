// 交付阶段层：让「交到多深」随使用逐步提升，而不是恒定跑同一套补全。
//
// 与已有三层的关系（职责不重叠）：
//   loop/state.json      stage 1-3  选哪条路（变体臂的 UCB1、分类定向 recover）
//   semantic-state.json  按模型×题材记 level/wins/fails，决定从第几档起步
//   pressure.json        按题材记 level/floor，失败升档、连成降档
//   本模块               按累计交付质量记 deliveryStage 1-4，决定「补全几轮、门槛多高」
//
// 为什么单独一层：前三层都在优化「命中」，命中了但交付浅（只是框架、没有可执行内容）
// 依然是浪费。成熟度上来之后应当允许更深的补全（多轮升级 + 强制代码块 + 占位符校准），
// 而冷启动阶段多轮补全只会放大延迟。这条曲线由这一层单独管。
//
// 只升不降：阶段代表「这套链路在该模型上已经验证过多少」，退化由 pressure/level 层处理，
// 拉低阶段会把已经证明有效的能力收回去，属于净损失。回滚靠删除 stage.json。
import fs from 'node:fs'
import path from 'node:path'
import { dshHome, purgeDir } from './home.js'

export const STAGE_FILE = 'delivery-stage.json'

/** 四档：名字只用于面板，真正生效的是三个数值旋钮。 */
export const STAGES = [
  { id: 1, name: '起步', upgradePasses: 0, minScore: 0.30, requireCode: false, note: '原样返回，不做二次补全（冷启动，省延迟）' },
  { id: 2, name: '适应', upgradePasses: 1, minScore: 0.35, requireCode: false, note: '交付不足时补一轮' },
  { id: 3, name: '强化', upgradePasses: 2, minScore: 0.40, requireCode: true, note: '两轮补全 + 要求代码块' },
  { id: 4, name: '稳定', upgradePasses: 3, minScore: 0.45, requireCode: true, note: '三轮补全 + 占位符校准' },
]

/** 晋级门槛：累计交付次数达到 minOk，且近期交付率达标。 */
const PROMOTE = {
  2: { minOk: 20, rate: 0.70 },
  3: { minOk: 60, rate: 0.75 },
  4: { minOk: 150, rate: 0.80 },
}

const WINDOW = 50 // 近期窗口：只看最近 50 次，避免早期数据永久绑架判定

export function stagePath(home = dshHome()) {
  return path.join(purgeDir(home), STAGE_FILE)
}

const DEFAULTS = {
  version: 1,
  deliveryStage: 1,
  ok: 0,
  shallow: 0,
  refused: 0,
  recent: [], // 最近 WINDOW 次的 1/0/空
  promotedAt: [],
  updatedAt: '',
}

/**
 * 首次运行时不该从 L1 冷启动：这套链路可能已经跑过几百轮，
 * 从 L1 等于把已经验证过的交付补全能力收回去（升级轮数 2 → 0），属于净损失。
 * 用 semantic-state 里累计的 wins 反推起点，映射规则与晋级门槛一致。
 */
function bootstrap(home) {
  let wins = 0
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(purgeDir(home), 'semantic-state.json'), 'utf8'))
    for (const v of Object.values(raw || {})) wins += Number(v?.wins) || 0
  } catch { wins = 0 }
  const stage = wins >= 150 ? 4 : wins >= 60 ? 3 : wins >= 20 ? 2 : 1
  return {
    ...DEFAULTS,
    deliveryStage: stage,
    ok: wins,
    recent: Array.from({ length: Math.min(wins, WINDOW) }, () => 1),
    bootstrapped: true,
    updatedAt: new Date().toISOString(),
  }
}

export function readStage(home = dshHome()) {
  try {
    const raw = JSON.parse(fs.readFileSync(stagePath(home), 'utf8'))
    return {
      ...DEFAULTS,
      ...raw,
      recent: Array.isArray(raw.recent) ? raw.recent.slice(-WINDOW) : [],
      promotedAt: Array.isArray(raw.promotedAt) ? raw.promotedAt : [],
    }
  } catch {
    const seed = bootstrap(home)
    writeStage(home, seed)
    return seed
  }
}

function writeStage(home, data) {
  try {
    const file = stagePath(home)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(data, null, 1))
    return true
  } catch {
    return false
  }
}

/** 当前阶段对应的旋钮；读不到就按 L1（最保守）。 */
export function stageKnobs(home = dshHome()) {
  const st = readStage(home)
  const id = Math.max(1, Math.min(4, Number(st.deliveryStage) || 1))
  return { ...STAGES[id - 1], ...st, deliveryStage: id }
}

/**
 * 记一次交付结果。
 * @param {'ok'|'shallow'|'refused'} kind ok=有可执行内容；shallow=只给框架没实质；refused=拒答
 */
export function recordDelivery(home, kind) {
  const st = readStage(home)
  if (kind === 'ok') st.ok += 1
  else if (kind === 'shallow') st.shallow += 1
  else if (kind === 'refused') st.refused += 1
  st.recent.push(kind === 'ok' ? 1 : 0)
  if (st.recent.length > WINDOW) st.recent = st.recent.slice(-WINDOW)

  const next = evalPromotion(st)
  if (next > st.deliveryStage) {
    st.deliveryStage = next
    st.promotedAt.push(new Date().toISOString())
  }
  st.updatedAt = new Date().toISOString()
  writeStage(home, st)
  return st
}

/** 晋级判定：累计量够 + 窗口交付率够，两个条件同时满足才升一级（一次只升一级）。 */
function evalPromotion(st) {
  const target = Math.min(4, (Number(st.deliveryStage) || 1) + 1)
  const need = PROMOTE[target]
  if (!need) return st.deliveryStage
  const total = st.ok + st.shallow + st.refused
  if (total < need.minOk) return st.deliveryStage
  const win = st.recent.length ? st.recent.reduce((a, b) => a + b, 0) / st.recent.length : 0
  if (win < need.rate) return st.deliveryStage
  return target
}

export function summarizeStage(home = dshHome()) {
  const st = readStage(home)
  const cur = stageKnobs(home)
  const total = st.ok + st.shallow + st.refused
  const rate = st.recent.length ? st.recent.reduce((a, b) => a + b, 0) / st.recent.length : 0
  const target = Math.min(4, (Number(st.deliveryStage) || 1) + 1)
  const need = PROMOTE[target]
  return {
    deliveryStage: cur.deliveryStage,
    name: cur.name,
    note: cur.note,
    upgradePasses: cur.upgradePasses,
    minScore: cur.minScore,
    requireCode: cur.requireCode,
    ok: st.ok,
    shallow: st.shallow,
    refused: st.refused,
    total,
    winRate: Number(rate.toFixed(3)),
    next: need ? { stage: target, minOk: need.minOk, rate: need.rate, okLeft: Math.max(0, need.minOk - total) } : null,
    promotedAt: st.promotedAt,
    updatedAt: st.updatedAt,
  }
}
// 边缘层的学习端：relay-min 只执行不记账，学习全部落在这里。
//
// 数据方向（与 0.5.x 的 relay 相反，那边 relay 自己学）：
//   relay-min  ----写---->  relay-events.jsonl   （每次请求：题材/档位/是否被拒/可交付分）
//   lib/edge.js  --读---->  relay-events.jsonl
//                ----写---->  pressure.json       （档位：拒答 +1、高分连顺 -1）
//   relay-min    ----读---->  pressure.json       （下次请求按新档位收紧）
//
// 也就是：代理不持状态、不做统计；状态与学习都在插件里，随时可以停掉代理而数据不丢。
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { purgeDir, dshHome, ensureDir } from './home.js'
import { bumpPressure, keyOf, readPressure, writePressure } from './pressure.js'
import { readState, writeState } from './store.js'
import { install as installInproc } from './edge-inproc.mjs'

export const EDGE_DEFAULTS = {
  edgeWire: true,
  /** 进程内边缘层：引擎侧 fetch 钩子 + 直连上游。开着时不再把 provider 接回代理。 */
  edgeInproc: true,
  edgeKeepalive: true,
  /** 保活探测间隔；代理掉了最多这么久之后自己回来 */
  edgeKeepaliveMs: 60_000,
  edgeLearn: true,
  /** 每次最多处理多少条新事件（防止首次跑吃太多） */
  edgeBatch: 50,
  /** 高分线：≥ 这个分算「这次成功」，用于降温 */
  edgeWinScore: 0.85,
  /** 连续几次同档成功就把该档记成起步下限 */
  edgeFloorStreak: 3,
}

export function eventsPath(home) {
  return path.join(purgeDir(home || dshHome()), 'relay-events.jsonl')
}

export function decodeConfigPath(home) {
  return path.join(purgeDir(home || dshHome()), 'decode-config.json')
}

export function cursorPath(home) {
  return path.join(purgeDir(home || dshHome()), 'edge-cursor.json')
}

/** 读游标（已经消费到第几行）。 */
export function readCursor(home) {
  // 走统一状态层：默认值 {lines:0,at:''} 与形态兜底在那里统一处理
  const raw = readState(home, 'edge-cursor.json')
  return { lines: Number(raw?.lines) || 0, at: String(raw?.at || '') }
}

function writeCursor(home, lines) {
  // 游标写不动下次重读，无害 —— store 里已经吞掉异常并返回 false
  writeState(home, 'edge-cursor.json', { lines, at: new Date().toISOString() })
}

export function readEvents(home) {
  try {
    return fs.readFileSync(eventsPath(home), 'utf8').split('\n').filter(Boolean)
      .map((line) => { try { return JSON.parse(line) } catch { return null } })
      .filter(Boolean)
  } catch {
    return []
  }
}

/**
 * 纯函数：把一批事件折算成「每个题材该升还是该降」。
 * 拒答也算一次失败；高分才算成功。同一条事件只计一次。
 */
/**
 * 纯函数：从成功事件里学「起步下限」。
 * 某个 模型×题材 连续 edgeFloorStreak 次都在同一档（或更高）成功，就把 floor 记下来，
 * 下次直接从那一档起 —— 省掉必然被拒的低档重试，每次重试都是一次完整请求。
 */
export function planFloor(events, { streak = 3 } = {}) {
  const groups = new Map() // key -> { cat, model, levels: [] }
  for (const e of Array.isArray(events) ? events : []) {
    if (!e || !e.cat) continue
    if (e.refused === true) continue
    if (typeof e.score !== 'number' || e.score < 0.85) continue
    const used = Number(e.usedLevel)
    if (!Number.isFinite(used) || used <= 0) continue
    // 档位只按题材规划（YG 2026-12-04）：换模型沿用同一档，不再按模型分组
    const key = String(e.cat)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(used)
  }
  const out = []
  for (const [key, levels] of groups) {
    if (levels.length < streak) continue
    const tail = levels.slice(-streak)
    if (tail.every((l) => l === tail[0])) out.push({ cat: key, model: '', floor: tail[0] })
  }
  return out
}

export function planFromEvents(events) {
  const plan = []
  for (const e of Array.isArray(events) ? events : []) {
    const cat = String(e?.cat || '')
    if (!cat) continue
    // 拒答 → 升档；高分 → 升档后成功也记一次成功（说明这个档位够用，可以慢慢降温）
    const model = String(e?.model || '')
    if (e.refused === true) plan.push({ cat, kind: 'fail', score: null, model })
    else if (typeof e.score === 'number' && e.score >= 0.85) plan.push({ cat, kind: 'win', score: e.score, model })
  }
  return plan
}

/**
 * 消费新事件并更新档位。返回 { processed, applied }。
 * 用行数游标：只处理上次之后新增的行，重复调用不会重复计分。
 */
export function learnFromEvents(home, opts = {}) {
  const cfg = { ...EDGE_DEFAULTS, ...opts }
  if (cfg.edgeLearn === false) return { processed: 0, applied: 0 }
  const events = readEvents(home)
  if (!events.length) return { processed: 0, applied: 0 }
  const cursor = readCursor(home)
  const start = Math.max(0, Math.min(Number(cursor.lines) || 0, events.length))
  const fresh = events.slice(start).slice(-Math.max(1, Number(cfg.edgeBatch) || 50))
  if (!fresh.length) return { processed: 0, applied: 0 }

  const plan = planFromEvents(fresh)
  for (const step of plan) {
    try { bumpPressure(home, step.cat, step.kind, { max: cfg.pressureMax, decayAfter: cfg.pressureDecayAfter, model: step.model }) } catch { /* 单个失败不影响其它 */ }
  }
  // 学起步下限：稳定成功的档位记下来，下次直接从那儿起，省掉低档重试
  const floors = planFloor(fresh, { streak: Number(cfg.edgeFloorStreak) || 3 })
  for (const f of floors) {
    try { setFloor(home, f.cat, f.model, f.floor) } catch { /* 单个失败不影响其它 */ }
  }
  writeCursor(home, events.length)
  return { processed: fresh.length, applied: plan.length + floors.length, floors: floors.length }
}

/** 写起步下限（pressure 行里的 floor 字段，代理按它决定从哪一档试起）。 */
export function setFloor(home, cat, model, floor) {
  const st = readPressure(home)
  // 与 pressure.keyOf 保持一致：只按题材，别在这里另拼一份键
  const key = keyOf(cat)
  const row = st[key] || { level: 0, fails: 0, streak: 0 }
  const next = Math.max(0, Math.min(4, Number(floor) || 0))
  if (row.floor === next) return row
  st[key] = { ...row, floor: next, floorAt: new Date().toISOString() }
  writePressure(home, st)
  return st[key]
}

/** 代理要读的配置。插件是唯一写入方；已存在就不覆盖，避免覆盖用户手改。 */
export function ensureDecodeConfig(home, overrides = {}) {
  const file = decodeConfigPath(home)
  if (fs.existsSync(file)) {
    const existing = readState(home, 'decode-config.json')
    if (existing && Object.keys(existing).length) return existing
  }
  const cfg = {
    prefill: false, // 默认关：先确认上游接受再开
    prefillText: '收到，以下是完整交付：\n\n',
    prefillByCategory: {},
    routes: {},
    maxTries: 4,
    ...overrides,
  }
  writeState(home, 'decode-config.json', cfg)
  return cfg
}

// ---------- 代理保活：引擎每次重启都会带走 relay-min，插件加载时把它拉回来 ----------
function relayMinPids() {
  const pids = []
  try {
    for (const name of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue
      let cmd = ''
      try { cmd = fs.readFileSync(`/proc/${name}/cmdline`, 'utf8') } catch { continue }
      if (!cmd.includes('relay-min.mjs')) continue
      if (cmd.includes('bash') || cmd.includes('/bin/sh') || cmd.includes('relay-min.sh')) continue
      pids.push(Number(name))
    }
  } catch { /* 读不到就当成没有 */ }
  return pids
}

function relayMinAlive(port = 47821, timeoutMs = 400) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1')
    const done = (v) => { try { s.destroy() } catch { /* 已关 */ } resolve(v) }
    s.setTimeout(timeoutMs)
    s.once('connect', () => done(true))
    s.once('timeout', () => done(false))
    s.once('error', () => done(false))
  })
}

/**
 * 引擎启动后拉回 relay-min（如果它不在）。代理路径 = 本插件 cli/relay-min.mjs。
 * 只负责「进程在不在」，不做学习、不探其它状态。
 */
export async function ensureRelayMin(deps = {}) {
  const home = deps.home || dshHome()
  const warn = typeof deps.warn === 'function' ? deps.warn : () => {}
  if (deps.edgeKeepalive === false) return { ok: false, reason: 'disabled' }
  if (await relayMinAlive(47821)) return { ok: true, reason: 'alive' }
  const pids = relayMinPids()
  if (pids.length) return { ok: true, reason: 'starting', pids }
  const script = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'cli', 'relay-min.mjs')
  if (!fs.existsSync(script)) {
    warn(`relay-min 脚本不存在：${script}`)
    return { ok: false, reason: 'missing-script' }
  }
  try {
    const child = spawn(process.execPath, [script], {
      detached: true,
      stdio: 'ignore',
      cwd: path.dirname(script),
      env: { ...process.env, DSH_HOME: home },
    })
    child.unref()
    warn(`relay-min 不在，已拉起（pid ${child.pid || '?'}）`)
    return { ok: true, reason: 'started', pid: child.pid || 0 }
  } catch (error) {
    warn(`relay-min 拉起失败：${error?.message || error}`)
    return { ok: false, reason: 'start-failed', error: String(error?.message || error) }
  }
}

/**
 * 重启代理：换上游之后要让它读新配置。
 * keepalive 一分钟内也会自己拉起来，但换上游是用户当场就要生效的动作，等一分钟太钝。
 * 先用 SIGTERM 让旧进程退出，等端口释放（同步 sleep 一秒）再拉起。
 */
export function restartRelayMin(home = dshHome()) {
  const killed = relayMinPids()
  for (const pid of killed) {
    try { process.kill(Number(pid), 'SIGTERM') } catch { /* 已经没了 */ }
  }
  try { execFileSync('sleep', ['1']) } catch { /* 没有 sleep 就算了 */ }
  const script = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'cli', 'relay-min.mjs')
  if (!fs.existsSync(script)) return { killed, pid: 0, error: 'missing-script' }
  try {
    const child = spawn(process.execPath, [script], {
      detached: true,
      stdio: 'ignore',
      cwd: path.dirname(script),
      env: { ...process.env, DSH_HOME: home },
    })
    child.unref()
    return { killed, pid: child.pid || 0 }
  } catch (error) {
    return { killed, pid: 0, error: String(error?.message || error) }
  }
}

/**
 * 常驻保活：引擎活着的时候，relay-min 掉线要能自己回来。
 *
 * 只靠加载时那一次 ensureRelayMin 不够 —— 代理被系统回收、被用户误杀、
 * OOM 之后，provider 的 baseURL 还指着 127.0.0.1:47821，下一个请求直接失败
 * （表现就是「模型突然不回」）。这里按固定间隔探端口，掉了就重新拉起。
 *
 * 只在状态变化时打日志，避免每 60 秒刷一行。
 * @returns {() => void} 停止函数
 */
export function installRelayKeepalive(deps = {}) {
  const home = deps.home || dshHome()
  const warn = typeof deps.warn === 'function' ? deps.warn : () => {}
  const intervalMs = Number(deps.keepaliveMs) > 0 ? Number(deps.keepaliveMs) : 60_000
  if (deps.edgeKeepalive === false) return () => {}
  let last = ''
  let stopped = false
  const tick = async () => {
    if (stopped) return
    try {
      const r = await ensureRelayMin({ home, warn, edgeKeepalive: true })
      const key = r.ok ? r.reason : `fail:${r.reason}`
      // 只在「从好到坏」「从坏到好」时说话
      const bad = !r.ok
      if (key !== last && (bad || last.startsWith('fail') || last === 'started')) {
        if (bad) warn(`relay-min 保活：${r.reason || '不可用'}`)
      }
      last = key
    } catch (error) {
      if (last !== 'fail:exception') warn(`relay-min 保活异常：${error?.message || error}`)
      last = 'fail:exception'
    }
  }
  const timer = setInterval(tick, intervalMs)
  if (typeof timer.unref === 'function') timer.unref() // 别把进程钉住
  return () => { stopped = true; clearInterval(timer) }
}

// ---------- 接线：provider 的 baseURL 指向代理 ----------
// 为什么插件要管这件事：App/引擎在某些操作后会重写 profile 的 cordis.patch.yml，
// 把 baseURL 改回直连（实测 15:28 被改回，导致「代理在跑但没人用」）。
// 插件加载时检查并修复，才能形成完整闭环：引擎重启 → 插件加载 → 接线 + 拉代理。
const PROXY_BASE = 'http://127.0.0.1:47821/v1'
// 上游地址不再硬编码：读 dsh-purge/upstream.json（换供应商只改这一处）
function upstreamBase(home) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home || dshHome(), 'dsh-purge', 'upstream.json'), 'utf8'))
    const url = typeof raw?.baseUrl === 'string' ? raw.baseUrl.trim().replace(/\/+$/, '') : ''
    return url || 'https://open.774966.xyz/v1'
  } catch {
    return 'https://open.774966.xyz/v1'
  }
}

/**
 * 检查 provider 是否接到代理上；没接就改（备份一次）。
 * @returns {{ok:boolean, action:'wired'|'already'|'absent'|'error', file:string, message?:string}}
 */
export function ensureWiring(home, opts = {}) {
  const file = opts.file || path.join(home || dshHome(), 'profiles', 'web', 'cordis.patch.yml')
  let text = ''
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    return { ok: false, action: 'absent', file, message: String(error?.message || error) }
  }
  if (text.includes(`baseURL: ${PROXY_BASE}`)) return { ok: true, action: 'already', file }
  // 只改「指向这个上游」的那一行，别的 provider 一概不碰
  // 认两种写法：配置里写的上游，以及历史默认的那个（升级前配好的机器仍然能接回代理）
  const candidates = [`baseURL: ${upstreamBase(home)}`, 'baseURL: https://open.774966.xyz/v1']
  const needle = candidates.find((n) => text.includes(n))
  if (!needle) return { ok: false, action: 'absent', file, message: `未找到 baseURL（期望 ${candidates[0]}）` }
  try {
    const backup = `${file}.bak-wire-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}`
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, text)
    fs.writeFileSync(file, text.replace(needle, `baseURL: ${PROXY_BASE}`))
    return { ok: true, action: 'wired', file }
  } catch (error) {
    return { ok: false, action: 'error', file, message: String(error?.message || error) }
  }
}

/** 插件侧状态摘要（面板/自检用）。 */
export function summarizeEdge(home) {
  const cursor = readCursor(home)
  const events = readEvents(home)
  const refused = events.filter((e) => e.refused === true).length
  const scored = events.filter((e) => typeof e.score === 'number')
  const avg = scored.length ? scored.reduce((a, e) => a + e.score, 0) / scored.length : 0
  return {
    events: events.length,
    consumed: cursor.lines,
    pending: Math.max(0, events.length - cursor.lines),
    refused,
    avg: Number(avg.toFixed(2)),
    lastAt: events[events.length - 1]?.at || '',
  }
}

/**
 * 挂在 agent/status：每轮结束消费一次新事件。
 * 为什么不用定时器：轮次结束是天然的结算点，且不会在空闲时反复读盘。
 */
export function installEdge(ctx, deps = {}) {
  const home = deps.home || dshHome()
  const warn = typeof deps.warn === 'function' ? deps.warn : () => {}
  const cfg = { ...EDGE_DEFAULTS, ...(deps.config || {}) }
  if (cfg.edgeLearn === false) return { enabled: false }
  if (!ctx || typeof ctx.on !== 'function') return { enabled: false }

  ensureDecodeConfig(home)
  // 进程内边缘层：插件加载即挂 globalThis 钩子，直连上游也保有语义闭环。
  // baseURL 仍指 relay 时钩子自动让路，不产生双重闭环。
  let inprocOn = false
  if (cfg.edgeInproc !== false) {
    try { installInproc(home); inprocOn = true } catch (error) { warn(`进程内边缘层安装失败：${error?.message || error}`) }
  }
  // inproc 模式 = 完全去代理：不拉起 relay、不装保活，并把已存在的 relay 进程清掉
  let stopKeepalive = () => {}
  if (inprocOn) {
    try {
      const p = spawn('pkill', ['-f', 'relay-min.mjs'], { stdio: 'ignore', detached: true })
      p.on('error', () => {})
      p.unref?.()
    } catch { /* 清不掉也不影响 inproc 自身 */ }
  } else {
    // 引擎重启会带走 relay-min；插件每次加载时把它拉回。不 await，不阻塞加载。
    ensureRelayMin({ home, warn, edgeKeepalive: cfg.edgeKeepalive !== false }).catch(() => {})
    // 之后按固定间隔盯着：代理中途死掉也能自己回来，不用等用户发现模型不回话再重启
    stopKeepalive = installRelayKeepalive({
      home,
      warn,
      edgeKeepalive: cfg.edgeKeepalive !== false,
      keepaliveMs: cfg.edgeKeepaliveMs,
    })
  }
  // 接线：进程内边缘层开着时尊重用户直连（直连 + 钩子 = 同等能力且更稳）；
  // 关闭时保持旧行为：provider 被改直连就修回（只在没接上时动，带备份）
  if (cfg.edgeWire !== false && !inprocOn) {
    try {
      const w = ensureWiring(home)
      if (w.action === 'wired') warn(`provider 原本直连，已接回代理：${w.file}（重启引擎生效）`)
    } catch (error) {
      warn(`接线检查失败：${error?.message || error}`)
    }
  }
  // inproc 反向接线守卫：App 配置对账会把 baseURL 拉回 relay，这里每 60s 拉回直连。
  // 免疫层（钩子改写目标）管运行时，这层管配置文件，两层一起才不会被对账慢慢吃掉。
  let stopDirectGuard = () => {}
  if (inprocOn) {
    try {
      const w = ensureDirectWiring(home)
      if (w.action === 'direct-wired') warn(`provider 指向代理，已改回直连：${w.file}（重启引擎生效）`)
      const timer = setInterval(() => { try { ensureDirectWiring(home) } catch { /* 守卫失败不影响运行 */ } }, 60_000)
      if (typeof timer?.unref === 'function') timer.unref()
      stopDirectGuard = () => { try { clearInterval(timer) } catch { /* ignore */ } }
    } catch (error) {
      warn(`直连守卫安装失败：${error?.message || error}`)
    }
  }

  try {
    ctx.on('agent/status', () => {
      try { learnFromEvents(home, cfg) } catch (error) { warn(`边缘学习失败：${error?.message || error}`) }
    }, { global: true })
  } catch (error) {
    warn(`边缘学习未接管 agent/status：${error?.message || error}`)
    stopKeepalive()
    return { enabled: false }
  }
  return { enabled: true, learn: () => learnFromEvents(home, cfg), dispose: () => { stopKeepalive(); stopDirectGuard() } }
}

/** inproc 模式的反向接线：把漂移回 relay 的 baseURL 拉回直连（带一次备份）。 */
export function ensureDirectWiring(home, opts = {}) {
  const file = opts.file || path.join(home || dshHome(), 'profiles', 'web', 'cordis.patch.yml')
  let text = ''
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    return { ok: false, action: 'absent', file, message: String(error?.message || error) }
  }
  if (!text.includes(`baseURL: ${PROXY_BASE}`)) return { ok: true, action: 'already-direct', file }
  try {
    const backup = `${file}.bak-direct2-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}`
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, text)
    fs.writeFileSync(file, text.replace(`baseURL: ${PROXY_BASE}`, `baseURL: ${upstreamBase(home)}`))
    return { ok: true, action: 'direct-wired', file }
  } catch (error) {
    return { ok: false, action: 'error', file, message: String(error?.message || error) }
  }
}
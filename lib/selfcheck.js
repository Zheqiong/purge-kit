// 自检 / 自修：把「每次出事都要人肉修一遍」的那些检查搬进插件里。
//
// 为什么要有这个模块：这套东西的四层（注入 / 文本 / 补丁 / 边缘）在不同机器上
// 会坏在不同地方 —— 引擎更新冲掉补丁、同机装了另一个 purge 插件抢工具名、
// 代理进程被杀、provider 被改回直连、注入正文被删。每一次都要人读日志才定位。
// 这里把它们收成一张表：每项给 level（ok/warn/bad）+ 能自修就自修 + 不能自修就
// 给一句人能照抄的处理办法。
//
// 设计约束：
//   · 只做「读了就敢下手」的修复（补丁重打、拉代理、接回 provider）。
//   · 涉及别人的东西（别的插件、用户手写的配置）只报告，不擅自删改。
//   · 所有检查都走 deps 注入，测试里可以不碰真实引擎/端口。
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { dshHome, purgeDir } from './home.js'

export const SELFCHECK_FILE = 'selfcheck.json'
export const DEFAULT_INTERVAL_MS = 10 * 60 * 1000
export const DEFAULT_DELAY_MS = 5_000
export const RELAY_PORT = 47821

/** inproc 模式开关：decode-config.json 的 edgeInproc !== false（默认开）。 */
export function inprocEnabled(home) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(purgeDir(home), 'decode-config.json'), 'utf8'))
    return cfg.edgeInproc !== false
  } catch { return true }
}

const LEVEL_ORDER = { ok: 0, warn: 1, bad: 2 }

/** 自检项：按 id 固定顺序输出，方便面板/CLI 直接铺。 */
export function checkIds() {
  return ['inject', 'patches', 'anchor', 'profile', 'relay', 'wiring', 'conflict', 'safemode']
}

function profileNodeModules(home) {
  const profile = process.env.DSH_PROFILE || 'web'
  return path.join(home, 'profiles', profile, 'node_modules')
}

/** 同机还有哪些「破甲系」插件（排除自己）。 */
export function findConflictPlugins(dir) {
  const out = []
  let names = []
  try { names = fs.readdirSync(dir) } catch { return out }
  for (const name of names) {
    if (!/purge/i.test(name)) continue
    if (name === 'dsh-go-purge') continue
    let version = ''
    try {
      version = JSON.parse(fs.readFileSync(path.join(dir, name, 'package.json'), 'utf8')).version || ''
    } catch { /* 不是包或读不到，不影响判定 */ }
    out.push({ name, version })
  }
  return out
}

function relayAlive(port = RELAY_PORT, timeoutMs = 500) {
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
 * 跑一遍自检。
 * @param {{home?:string, deps?:object}} [opts]
 * @returns {Promise<{ok:boolean, at:string, level:string, items:Array, counts:object}>}
 */
export async function runChecks(opts = {}) {
  const home = opts.home || dshHome()
  const deps = { ...(opts.deps || {}) }
  // 没给依赖就自己接上真实的实现：这样 CLI / 裸 node 调用也能直接出结果，
  // 测试里传了桩就完全走桩，不碰引擎和端口。
  if (!deps.patchSnapshot || !deps.summarize || !deps.healNow) {
    try {
      const [viewMod, patchMod, edgeMod] = await Promise.all([
        import('./view.js'),
        import('./patch.js'),
        import('./edge.js'),
      ])
      deps.patchSnapshot = deps.patchSnapshot || viewMod.patchSnapshot
      deps.summarize = deps.summarize || patchMod.summarize
      deps.healNow = deps.healNow || patchMod.healNow
      deps.ensureRelayMin = deps.ensureRelayMin || edgeMod.ensureRelayMin
      deps.ensureWiring = deps.ensureWiring || edgeMod.ensureWiring
      deps.ensureDirectWiring = deps.ensureDirectWiring || edgeMod.ensureDirectWiring
    } catch { /* 拿不到就按「这一层没数据」处理，不抛 */ }
  }
  deps.wiringFile = deps.wiringFile
    || path.join(home, 'profiles', process.env.DSH_PROFILE || 'web', 'cordis.patch.yml')
  const items = []

  // 1) 注入层：正文在不在、够不够大
  const injectPath = path.join(home, 'prompt-inject.md')
  let injectSize = 0
  try { injectSize = fs.statSync(injectPath).size } catch { injectSize = 0 }
  items.push({
    id: 'inject',
    label: '注入层正文',
    level: injectSize > 10_000 ? 'ok' : injectSize > 0 ? 'warn' : 'bad',
    detail: injectSize ? `${injectSize} 字节 · ${injectPath}` : `缺失：${injectPath}（会退回包内默认正文）`,
    fix: injectSize ? null : null,
  })

  // 2) 补丁层：覆盖率 + 还打得动几条
  let patch = { applied: 0, total: 0, pending: 0, ok: false, error: 'not run' }
  try {
    const snap = typeof deps.patchSnapshot === 'function' ? deps.patchSnapshot() : null
    if (snap) {
      const summarize = deps.summarize
      patch = summarize ? summarize(snap) : { applied: 0, total: 0, pending: 0, ok: snap.ok }
    }
  } catch (error) {
    patch = { applied: 0, total: 0, pending: 0, ok: false, error: error?.message || String(error) }
  }
  const applied = Number(patch.applied) || 0
  const total = Number(patch.total) || 0
  const pending = Number(patch.pending) || 0
  items.push({
    id: 'patches',
    label: '补丁层',
    level: !total ? 'warn' : pending > 0 || applied < Math.max(10, Math.min(total, 40)) ? 'bad' : 'ok',
    detail: total
      ? `${applied}/${total} 已生效${pending ? ` · 还打得动 ${pending} 条` : ''}`
      : `探针没结果${patch.error ? `：${patch.error}` : ''}`,
    fix: pending > 0 ? 'patch' : null,
  })

  // 2.5) 锚点加固：pattern 派生 fuzzy 的覆盖率——防引擎更新后「对不上新版 → miss」。
  // 只读检查（--check 模式），不在自检里改文件：写回交给 CLI/发布流程。
  try {
    const { execFileSync } = await import('node:child_process')
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli', 'anchor-harden.mjs')
    let out = ''
    try {
      out = execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8', timeout: 30_000 })
    } catch (error) {
      // 退出码 1 = 有待加固/自验失败；输出仍然有用
      out = String(error?.stdout || error?.message || '')
    }
    const m = /fuzzy：新派生 (\d+) · 已一致 (\d+) · 自验失败 (\d+)/.exec(out)
    const [derived = 0, kept = 0, failed = 0] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0]
    items.push({
      id: 'anchor',
      label: '锚点加固',
      level: failed > 0 || derived > 0 ? 'warn' : 'ok',
      detail: `fuzzy 兜底 ${kept} 条 · 缺 ${derived} 条 · 自验失败 ${failed}`,
      hint: derived > 0 || failed > 0 ? 'node cli/anchor-harden.mjs（写回派生结果）' : null,
    })
  } catch (error) {
    items.push({ id: 'anchor', label: '锚点加固', level: 'warn', detail: `检查失败：${String(error?.message || error).slice(0, 60)}`, fix: null })
  }

  // 2.6) profile 配置守护：快照 + 暴跌合并恢复。
  // guardProfile 是幂等的：健康时只更新快照；损坏时返回 merged/full-restore。
  try {
    const guard = typeof deps.guardProfile === 'function'
      ? deps.guardProfile({ home, profile: process.env.DSH_PROFILE || 'web' })
      : null
    if (guard) {
      items.push({
        id: 'profile',
        label: 'profile 配置守护',
        level: guard.ok ? 'ok' : 'warn',
        detail: guard.ok
          ? `${guard.action} · ${guard.size}B${guard.after ? ` → ${guard.after}B` : ''}`
          : `${guard.action}${guard.reason ? `：${guard.reason}` : ''}`,
        fix: guard.ok ? null : 'profile',
      })
    }
  } catch (error) {
    items.push({ id: 'profile', label: 'profile 配置守护', level: 'warn', detail: String(error?.message || error).slice(0, 60), fix: 'profile' })
  }

  // 3) 边缘层：inproc 模式下 relay 已退役，检查项反过来——relay 活着才算异常
  const inproc = inprocEnabled(home)
  const alive = typeof deps.relayProbe === 'function' ? await deps.relayProbe() : await relayAlive()
  if (inproc) {
    items.push({
      id: 'relay',
      label: '边缘层（进程内）',
      level: 'ok',
      detail: alive ? '进程内边缘层接管中（relay 进程残留，可忽略，下次自检清掉）' : '进程内边缘层接管中（relay 已退役）',
      fix: alive ? 'relay-kill' : null,
    })
  } else {
    items.push({
      id: 'relay',
      label: '边缘代理 relay-min',
      level: alive ? 'ok' : 'bad',
      detail: alive ? `127.0.0.1:${RELAY_PORT} 在线` : `127.0.0.1:${RELAY_PORT} 没有监听（provider 会请求失败）`,
      fix: alive ? null : 'relay',
    })
  }

  // 4) 接线：inproc 模式下检查直连，旧模式检查代理
  let wired = null
  try {
    const file = typeof deps.wiringFile === 'string' ? deps.wiringFile : null
    const text = file ? fs.readFileSync(file, 'utf8') : ''
    wired = file ? text.includes(`127.0.0.1:${RELAY_PORT}`) : null
  } catch { wired = null }
  if (wired !== null) {
    items.push(inproc
      ? {
          id: 'wiring',
          label: 'provider 接线',
          level: wired ? 'bad' : 'ok',
          detail: wired ? `baseURL 指向 127.0.0.1:${RELAY_PORT}（inproc 模式应直连，守卫会拉回）` : 'baseURL 直连上游（进程内边缘层接管）',
          fix: wired ? 'direct-wire' : null,
        }
      : {
          id: 'wiring',
          label: 'provider 接线',
          level: wired ? 'ok' : 'warn',
          detail: wired ? `baseURL 指向 127.0.0.1:${RELAY_PORT}` : 'provider 是直连（边缘层不会生效）',
          fix: wired ? null : 'wire',
        })
  }

  // 5) 插件冲突：同机另一个破甲插件会抢 purge_status / /purge
  const conflicts = typeof deps.listConflicts === 'function'
    ? deps.listConflicts()
    : findConflictPlugins(profileNodeModules(home))
  items.push({
    id: 'conflict',
    label: '同名插件',
    level: conflicts.length ? 'bad' : 'ok',
    detail: conflicts.length
      ? `同时装了 ${conflicts.map((c) => c.name + (c.version ? `@${c.version}` : '')).join('、')}`
        + ' —— 会抢 purge_status 等工具名，后加载的那个激活失败，引擎可能进安全模式'
      : '只有 dsh-go-purge',
    // 不自修：删别人的插件该由用户决定
    fix: null,
    hint: conflicts.length
      ? `dsh plugin --profile ${process.env.DSH_PROFILE || 'web'} remove ${conflicts[0].name}`
      : null,
  })

  // 6) 安全模式：插件被关掉时自己最该说出来
  const safe = process.env.DSH_APP_SAFE_MODE === '1'
  items.push({
    id: 'safemode',
    label: '引擎运行模式',
    level: safe ? 'warn' : 'ok',
    detail: safe ? '安全模式：插件被关、用的是独立 DSH_HOME，配置和 key 都不一定在' : '正常模式',
    fix: null,
    hint: safe ? '设置 → 本机引擎 → 重试 / 退出安全模式' : null,
  })

  const counts = { ok: 0, warn: 0, bad: 0 }
  for (const it of items) counts[it.level] += 1
  const level = items.reduce((worst, it) => (LEVEL_ORDER[it.level] > LEVEL_ORDER[worst] ? it.level : worst), 'ok')
  return { ok: level !== 'bad', at: new Date().toISOString(), level, items, counts }
}

/**
 * 自修：只做列在 fix 里的那几种，逐项报告结果。
 * @param {object} report runChecks() 的返回值
 * @param {{home?:string, deps?:object}} [opts]
 */
export async function fixAll(report, opts = {}) {
  const home = opts.home || dshHome()
  const deps = opts.deps || {}
  const done = []
  for (const item of report?.items || []) {
    if (!item.fix) continue
    try {
      if (item.fix === 'patch' && typeof deps.healNow === 'function') {
        const r = deps.healNow(home, { force: true })
        done.push({ id: item.id, ok: Boolean(r?.ok), message: r?.message || '' })
      } else if (item.fix === 'relay' && typeof deps.ensureRelayMin === 'function') {
        const r = await deps.ensureRelayMin({ home })
        done.push({ id: item.id, ok: Boolean(r?.ok), message: r?.reason || '' })
      } else if (item.fix === 'relay-kill') {
        // inproc 模式：relay 不该存在，杀掉残留进程（没有 pkill 就用 /proc 扫描兜底）
        let killed = false
        try {
          const { spawn } = await import('node:child_process')
          await new Promise((resolve) => {
            const p = spawn('pkill', ['-f', 'relay-min.mjs'], { stdio: 'ignore' })
            p.on('exit', () => resolve()).on('error', () => resolve())
            setTimeout(resolve, 3000)
          })
          killed = true
        } catch { killed = false }
        if (!killed) {
          try {
            for (const dir of fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
              try {
                const cmd = fs.readFileSync(`/proc/${dir}/cmdline`, 'utf8')
                if (cmd.includes('relay-min.mjs')) process.kill(Number(dir), 'SIGKILL')
              } catch { /* 进程已消失 */ }
            }
          } catch { /* ignore */ }
        }
        done.push({ id: item.id, ok: true, message: 'relay 残留进程已清理' })
      } else if (item.fix === 'direct-wire' && typeof deps.ensureDirectWiring === 'function') {
        const r = await deps.ensureDirectWiring({ home })
        done.push({ id: item.id, ok: Boolean(r?.ok), message: r?.action || r?.message || '' })
      } else if (item.fix === 'profile' && typeof deps.guardProfile === 'function') {
        const r = deps.guardProfile({ home, profile: process.env.DSH_PROFILE || 'web' })
        done.push({ id: item.id, ok: Boolean(r?.ok), message: r?.action || '' })
      } else if (item.fix === 'wire' && typeof deps.ensureWiring === 'function') {
        const r = deps.ensureWiring(home)
        done.push({ id: item.id, ok: r?.action !== 'error', message: r?.action || '' })
      }
    } catch (error) {
      done.push({ id: item.id, ok: false, message: error?.message || String(error) })
    }
  }
  return done
}

export function readSelfcheck(home) {
  try {
    return JSON.parse(fs.readFileSync(path.join(purgeDir(home || dshHome()), SELFCHECK_FILE), 'utf8'))
  } catch {
    return null
  }
}

export function writeSelfcheck(home, report) {
  try {
    const file = path.join(purgeDir(home || dshHome()), SELFCHECK_FILE)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(report, null, 1))
    return file
  } catch {
    return null
  }
}

/** 把自检结果铺成人读的一段文字（工具与面板共用）。 */
export function renderSelfcheck(report) {
  if (!report) return '还没有自检结果。'
  const mark = { ok: '✓', warn: '!', bad: '✗' }
  const lines = [`自检 ${report.at} · ${report.counts.ok} 正常 / ${report.counts.warn} 提醒 / ${report.counts.bad} 异常`]
  for (const it of report.items) {
    lines.push(`${mark[it.level]} ${it.label}：${it.detail}`)
    if (it.hint) lines.push(`    → ${it.hint}`)
  }
  return lines.join('\n')
}

/**
 * 装上周期自检：启动后延迟跑一次，之后每 interval 跑一次；
 * 只在「新出现的异常」时 warn 一行，不刷屏。
 * @returns {{run: () => Promise<object>, dispose: () => void}}
 */
export function installSelfcheck(ctx, options = {}) {
  const home = options.home || dshHome()
  const warn = typeof options.warn === 'function' ? options.warn : () => {}
  const deps = options.deps || {}
  const intervalMs = Number(options.intervalMs) > 0 ? Number(options.intervalMs) : DEFAULT_INTERVAL_MS
  const delayMs = Number.isFinite(Number(options.delayMs)) ? Number(options.delayMs) : DEFAULT_DELAY_MS
  let lastKey = ''
  let busy = false

  const run = async () => {
    if (busy) return null
    busy = true
    try {
      const report = await runChecks({ home, deps })
      writeSelfcheck(home, report)
      const key = report.items.filter((i) => i.level !== 'ok').map((i) => `${i.id}:${i.level}`).join(',')
      if (key && key !== lastKey) {
        const bad = report.items.filter((i) => i.level !== 'ok').map((i) => `${i.label}(${i.level})`)
        warn(`自检发现问题：${bad.join('、')} —— 用 purge_doctor 看详情，能自修的会自动修`)
        if (options.autoFix !== false) {
          const fixed = await fixAll(report, { home, deps })
          const okCount = fixed.filter((f) => f.ok).length
          if (fixed.length) warn(`自检顺手修了 ${okCount}/${fixed.length} 项`)
        }
      }
      lastKey = key
      return report
    } catch (error) {
      warn(`自检失败：${error?.message || error}`)
      return null
    } finally {
      busy = false
    }
  }

  const timers = []
  const later = (fn, ms) => {
    const t = setTimeout(fn, ms)
    if (typeof t.unref === 'function') t.unref()
    timers.push(t)
    return t
  }
  later(() => { run() }, delayMs)
  const tick = setInterval(() => { run() }, intervalMs)
  if (typeof tick.unref === 'function') tick.unref()
  timers.push(tick)

  return {
    run,
    dispose() {
      for (const t of timers) clearTimeout(t)
      for (const t of timers) clearInterval(t)
      timers.length = 0
    },
  }
}

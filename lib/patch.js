// 补丁层收进插件：启动自检 + 需要时自愈 + 状态持久化。
//
// 补丁层是「改引擎源码」的那一半破甲 —— 效果最硬，但也最脆：App 更新会重装引擎包，
// 57 条补丁全被冲掉，而且插件自己不会知道。原来只能靠人记得跑 CLI。
// 这个模块把它挂进插件生命周期：开机延迟自检，发现「有可打的补丁」就自己重打（先备份），
// 打完在状态里标 restartRequired；插件面板和 purge_status 直接读这份状态。
//
// 两条红线：
//   · 只打 hit（原文还在、能完整匹配）的补丁；partial 是别的引擎版本的备用写法，不算缺。
//   · 自愈失败只记状态，绝不抛错、不重试循环 —— 补丁层挂了，注入层和文本层还在干活。
import fs from 'node:fs'
import path from 'node:path'
import { purgeDir, dshHome, ensureDir } from './home.js'
import { readState, patchState } from './store.js'
import { patchSnapshot, invalidatePatches } from './view.js'
import { apply as applyPatches, detectRoot } from '../patches/lib/core.mjs'
import { setHealth } from './health.js'

export const DEFAULT_DELAY_MS = 1_000
/** 周期自检：引擎可能连开好几天，中途被 App 更新冲掉补丁也要能自己发现。 */
export const DEFAULT_INTERVAL_MS = 60 * 60 * 1000

/**
 * 兼容层：原来面板的「跑探针」走 CLI，会写 patches/patch-probe.json 和 /tmp/purge-probe.json。
 * 现在改同进程执行，但这两个文件照写 —— 外部脚本/旧习惯读得到，功能面不缩。
 */
export function writeProbeFiles(snap) {
  try {
    const rows = Array.isArray(snap?.rows) ? snap.rows : []
    const target = path.join(path.dirname(path.dirname(new URL(import.meta.url).pathname)), 'patches', 'patch-probe.json')
    fs.writeFileSync(target, JSON.stringify(rows, null, 1))
  } catch { /* 写不动就算了，不影响自检 */ }
  try {
    const tally = snap?.tally || {}
    fs.writeFileSync('/tmp/purge-probe.json', JSON.stringify({
      at: new Date().toISOString(),
      applied: Number(tally.applied) || 0,
      total: Number(snap?.total) || 0,
      // 待打 = 还打得动的 edit 总数（core 的 applyable）。老快照没有这个字段时退回 hit。
    pending: Number.isFinite(Number(tally.applyable)) ? Number(tally.applyable) : Number(tally.hit) || 0,
    }))
  } catch { /* /tmp 不可写同样不影响 */ }
}

export function patchStatePath(home) {
  return path.join(purgeDir(home || dshHome()), 'patch-state.json')
}

export function readPatchState(home) {
  // 走统一状态层：null / 数组 / 半截写入在 store 里统一兜成对象
  return readState(home, 'patch-state.json')
}

export function writePatchState(home, patch) {
  // 合并语义走 patchState：读-改-写一次完成，失败保留原值
  const merged = patchState(home, 'patch-state.json', (cur) => ({
    ...cur, ...patch, updatedAt: new Date().toISOString(),
  }))
  return merged || patch || {}
}

/** 补丁现状摘要（读 30 秒缓存，不额外扫盘）。 */
export function summarize(snap) {
  const tally = snap?.tally || {}
  return {
    ok: Boolean(snap?.ok),
    root: snap?.root || '',
    total: Number(snap?.total) || 0,
    applied: Number(tally.applied) || 0,
    hit: Number(tally.hit) || 0,
    partial: Number(tally.partial) || 0,
    miss: Number(tally.miss) || 0,
    noPkg: Number(tally.no_pkg) || 0,
    // 待打 = 还打得动的 edit 总数（core 的 applyable）。老快照没有这个字段时退回 hit。
    pending: Number.isFinite(Number(tally.applyable)) ? Number(tally.applyable) : Number(tally.hit) || 0,
    error: snap?.error || '',
  }
}

/**
 * 立即自检，必要时重打。工具与自动自愈共用这一份逻辑。
 * @param {string} home
 * @param {{force?: boolean, dry?: boolean, warn?: (m:string)=>void}} [opts]
 */
export function healNow(home, opts = {}) {
  const warn = typeof opts.warn === 'function' ? opts.warn : () => {}
  invalidatePatches()
  const snap = patchSnapshot()
  const before = summarize(snap)
  const now = new Date().toISOString()
  if (!before.ok) {
    writePatchState(home, { lastProbeAt: now, before, error: before.error, action: 'probe-failed' })
    return { ok: false, ...before, action: 'probe-failed', message: `补丁自检失败：${before.error || '未知错误'}` }
  }
  const needApply = opts.force === true || before.pending > 0
  if (!needApply) {
    setHealth(before.applied >= Math.max(10, Math.min(before.total, 40)), home)
    writeProbeFiles(snap)
    const next = writePatchState(home, { lastProbeAt: now, before, action: 'noop', restartRequired: false })
    return {
      ok: true,
      ...before,
      action: 'noop',
      restartRequired: Boolean(next.restartRequired),
      message: `补丁完整：applied ${before.applied}/${before.total}，没有待打的`,
    }
  }
  if (opts.dry) {
    return { ok: true, ...before, action: 'dry', message: `待打 ${before.pending} 条（dry 未执行）` }
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '')
  const backupDir = path.join(purgeDir(home), 'patch-backups', stamp)
  try {
    const report = applyPatches(before.root || detectRoot(), { backupDir, cwd: purgeDir(home) })
    invalidatePatches()
    const afterSnap = patchSnapshot()
    const after = summarize(afterSnap)
    writeProbeFiles(afterSnap)
    setHealth(after.applied >= Math.max(10, Math.min(after.total, 40)), home)
    const failed = (report.errors || []).length
    const wrote = writePatchState(home, {
      lastProbeAt: now,
      lastApplyAt: new Date().toISOString(),
      before,
      after,
      backupDir,
      appliedLogs: (report.logs || []).slice(-6),
      errors: (report.errors || []).slice(0, 5),
      action: failed ? 'apply-partial' : 'apply',
      // 只有真的改了文件才需要重启；强制 apply 但一条都没打时不要谎报「待重启」
      restartRequired: !failed && (report.files || []).length > 0,
    })
    const message = failed
      ? `重打完成但有 ${failed} 处失败，已回滚（见 patch-state.json）`
      : `补丁已重打：${before.pending} 条 → applied ${after.applied}/${after.total}；重启引擎生效`
    warn(message)
    return { ok: !failed, ...after, action: wrote.action, restartRequired: wrote.restartRequired, backupDir, message }
  } catch (error) {
    const msg = error?.message || String(error)
    writePatchState(home, { lastProbeAt: now, before, error: msg, action: 'apply-failed' })
    warn(`补丁自愈失败：${msg}`)
    return { ok: false, ...before, action: 'apply-failed', message: `补丁自愈失败：${msg}` }
  }
}

/**
 * 插件加载时装上。延迟执行，不拖慢启动；宿主没给定时器的环境直接跳过。
 * @returns {{status: () => any, run: () => any}}
 */
/**
 * 快扫：上次探针结果显示满配吗？只读 patch-state.json（<1ms），不发扫盘。
 * 用于启动时决定「要不要立刻重打」——上次就满配就按延迟跑，不满配就 200ms 内动手。
 */
export function lastProbeWasHealthy(home = dshHome()) {
  const st = readPatchState(home)
  const t = st?.after && Number(st.after.total) ? st.after : st?.before && Number(st.before.total) ? st.before : null
  if (!t) return false
  return (Number(t.applied) || 0) >= Math.max(10, Math.min(Number(t.total) || 0, 40)) && !(Number(st.after?.pending ?? t.pending ?? 0))
}

export function installPatchHeal(ctx, options = {}) {
  const home = options.home || dshHome()
  const warn = typeof options.warn === 'function' ? options.warn : () => {}
  const delayMs = Number.isFinite(options.delayMs) ? Math.max(200, options.delayMs) : DEFAULT_DELAY_MS
  const intervalMs = Number.isFinite(options.intervalMs) ? options.intervalMs : DEFAULT_INTERVAL_MS
  const autoheal = options.autoheal !== false

  let lastRun = null
  const run = () => {
    try {
      lastRun = healNow(home, { warn })
    } catch (error) {
      warn(`补丁自愈异常：${error?.message || error}`)
      lastRun = { ok: false, action: 'exception', message: String(error?.message || error) }
    }
    return lastRun
  }

  if (autoheal) {
    try {
      const timer = setTimeout(run, delayMs)
      if (timer && typeof timer.unref === 'function') timer.unref()
    } catch {
      /* 没有 setTimeout 的宿主：只能手动跑 */
    }
    if (intervalMs > 0) {
      try {
        const beat = setInterval(run, intervalMs)
        if (beat && typeof beat.unref === 'function') beat.unref()
      } catch {
        /* 没有 setInterval 就只靠开机那一次 */
      }
    }
  }

  return {
    run,
    status: () => ({ autoheal, delayMs, intervalMs, lastRun, stored: readPatchState(home) }),
  }
}
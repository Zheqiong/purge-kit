// relay 保活：进程掉了就拉起来，不占界面、不暴露按钮。
//
// 为什么放在插件里：relay 是独立进程，没有任何守护（systemd 在 Android proot 里不存在），
// 旧的 local-purge-status 用 15 秒探活承担这件事，它被禁用后这个能力就断了。
// 这里只补「探活 + 拉起」这一段，重启/部署仍然走 scripts/deploy-relay.sh。
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { dshHome, purgeDir, ensureDir } from './home.js'

export const RELAY_DEFAULTS = {
  relayKeepalive: true,
  relayPort: 47821,
  relayCheckMs: 30_000,
  relayScript: '/sdcard/Download/DSH-Go/purge-relay.mjs',
}

/** 现在跑着的 relay 进程（排除扫描命令自身）。 */
export function relayPids() {
  const pids = []
  try {
    for (const name of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue
      let cmd = ''
      try { cmd = fs.readFileSync(`/proc/${name}/cmdline`, 'utf8') } catch { continue }
      if (!cmd.includes('purge-relay.mjs')) continue
      if (cmd.includes('bash') || cmd.includes('/bin/sh')) continue
      pids.push(Number(name))
    }
  } catch { /* /proc 读不到就当成没有 */ }
  return pids
}

/** 纯函数：给「端口在不在 + 有几个进程」，决定该怎么做。 */
export function keepaliveDecision({ online, pids, scriptExists }) {
  if (online) return 'ok'
  if (!scriptExists) return 'missing'
  if (Array.isArray(pids) && pids.length) return 'wait' // 进程在但还没监听，别急着再起一个
  return 'start'
}

export function relayAlive(port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1')
    const done = (value) => { try { socket.destroy() } catch { /* 已关 */ } resolve(value) }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

function statePath(home) {
  return path.join(purgeDir(home || dshHome()), 'relay-keepalive.json')
}

export function readKeepaliveState(home) {
  try {
    const raw = JSON.parse(fs.readFileSync(statePath(home), 'utf8'))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  } catch {
    return {}
  }
}

function note(home, patch) {
  try {
    ensureDir(purgeDir(home))
    const next = { ...readKeepaliveState(home), ...patch, at: new Date().toISOString() }
    fs.writeFileSync(statePath(home), JSON.stringify(next, null, 1))
  } catch { /* 记账失败不影响保活 */ }
}

/**
 * 装一个后台探活。interval 已 unref，不会拦住进程退出。
 * @param {{ home: string, config?: any, warn?: (m: string) => void }} deps
 */
export function installRelayKeepalive(deps = {}) {
  const home = deps.home || dshHome()
  const cfg = { ...RELAY_DEFAULTS, ...(deps.config || {}) }
  const warn = typeof deps.warn === 'function' ? deps.warn : () => {}

  if (cfg.relayKeepalive === false) return { enabled: false, check: async () => 'off', dispose() {} }

  const check = async () => {
    const port = Number(cfg.relayPort) || RELAY_DEFAULTS.relayPort
    const script = String(cfg.relayScript || RELAY_DEFAULTS.relayScript)
    const online = await relayAlive(port)
    let scriptExists = false
    try { scriptExists = fs.statSync(script).isFile() } catch { scriptExists = false }
    const pids = relayPids()
    const action = keepaliveDecision({ online, pids, scriptExists })
    if (action === 'start') {
      try {
        const child = spawn(process.execPath, [script], {
          detached: true,
          stdio: 'ignore',
          cwd: path.dirname(script),
          env: process.env,
        })
        child.unref()
        note(home, { lastStartAt: new Date().toISOString(), lastAction: 'start', pid: child.pid || 0 })
        warn(`relay 掉线，已重新拉起（pid ${child.pid || '?'}）`)
      } catch (error) {
        note(home, { lastAction: 'start-failed', error: String(error?.message || error) })
        warn(`relay 拉起失败：${error?.message || error}`)
      }
    } else if (action === 'missing') {
      note(home, { lastAction: 'missing-script', script })
    } else {
      note(home, { lastAction: action, online, pids })
    }
    return action
  }

  const timer = setInterval(() => { check().catch(() => {}) }, Number(cfg.relayCheckMs) || RELAY_DEFAULTS.relayCheckMs)
  if (timer && typeof timer.unref === 'function') timer.unref()
  // 启动后先探一次：引擎重启时 relay 往往也没了
  Promise.resolve().then(check).catch(() => {})

  return {
    enabled: true,
    check,
    dispose() { clearInterval(timer) },
  }
}

#!/usr/bin/env node
/**
 * engine-restart.mjs — 安全重启本机 dsh 引擎
 *   1. 找到 `dsh/lib/bin.js web` 进程并记下原命令行
 *   2. SIGTERM → 等 10s → 还在就 SIGKILL
 *   3. 轮询 127.0.0.1:3080 最多 20s：App 自己拉起来就算成功
 *   4. 没人拉就用原命令行 detached 启动（日志 /tmp/dsh-engine.log），再轮询 20s
 * 用法：node engine-restart.mjs [--delay 3]
 */
import { readdirSync, readFileSync, openSync } from 'node:fs'
import { spawn } from 'node:child_process'

const delay = (() => { const i = process.argv.indexOf('--delay'); return i > 0 ? Number(process.argv[i + 1]) || 0 : 0 })()
const PORT = 3080
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function findEngine() {
  for (const p of readdirSync('/proc')) {
    if (!/^\d+$/.test(p)) continue
    let cmd = ''
    try { cmd = readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ') } catch { continue }
    if (cmd.includes('dsh/lib/bin.js') && /\bweb\b/.test(cmd)) return { pid: Number(p), argv: cmd.split(' ') }
  }
  return null
}

async function alive() {
  const c = new AbortController()
  const t = setTimeout(() => c.abort(), 1200)
  try { await fetch(`http://127.0.0.1:${PORT}/`, { signal: c.signal }); return true }
  catch { return false }
  finally { clearTimeout(t) }
}

async function waitUp(ms) {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await alive()) return true; await sleep(700) }
  return false
}

if (delay) await sleep(delay * 1000)

const eng = findEngine()
if (!eng) { console.log('未找到引擎进程'); process.exit(1) }
console.log(`kill ${eng.pid}`)
try { process.kill(eng.pid, 'SIGTERM') } catch (e) { console.log('SIGTERM 失败 ' + e.message) }
await sleep(3000)
let still = true
try { process.kill(eng.pid, 0); still = true } catch { still = false }
if (still) { try { process.kill(eng.pid, 'SIGKILL'); console.log('SIGKILL') } catch {} }
await sleep(1500)

if (await waitUp(20000)) { console.log('引擎已由 App 重新拉起'); process.exit(0) }

const out = openSync('/tmp/dsh-engine.log', 'a')
const [cmd, ...args] = eng.argv
const child = spawn(cmd, args, { detached: true, stdio: ['ignore', out, out], cwd: '/root/workspace' })
child.unref()
console.log(`手动拉起 pid=${child.pid}`)
if (await waitUp(25000)) { console.log('引擎就绪'); process.exit(0) }
console.log('引擎未就绪，看 /tmp/dsh-engine.log'); process.exit(2)
// A local dsh-go plugin. Runs inside the DSH engine (Node); the dsh-go app draws
// what package.json "dshGo" declares and calls these handlers when tapped.
//
// 这一版把壳补成真的：引擎启动时探活并拉起 purge-relay，进程掉了自动重启，
// 面板显示的状态来自真实探活，不再是写死的“运行中”。
import { spawn } from 'node:child_process'
import { openSync, existsSync } from 'node:fs'
import path from 'node:path'

export const name = 'local-proxy-manager'

const PORT = 47821
const CANDIDATES = [
  '/sdcard/Download/DSH-Go/purge-relay.mjs',
  '/root/workspace/purge-relay.mjs',
]
const SCRIPT = CANDIDATES.find((p) => existsSync(p)) || CANDIDATES[1]
const DIR = path.dirname(SCRIPT)
const LOG = '/tmp/purge-relay-service.log'
const RETRY_MS = 3000
const PROBE_MS = 15000

let child = null
let retryTimer = null
let probeTimer = null
let stopping = false
let lastExit = null
let lastUp = null

async function probe(timeout = 1500) {
  const c = new AbortController()
  const t = setTimeout(() => c.abort(), timeout)
  try {
    // relay 只认 POST /chat/completions，其余一律 404；能拿到任何响应就算活着。
    await fetch(`http://127.0.0.1:${PORT}/`, { method: 'POST', body: '{}', signal: c.signal })
    lastUp = Date.now()
    return true
  } catch {
    return false
  } finally {
    clearTimeout(t)
  }
}

function spawnRelay() {
  if (stopping) return
  const out = openSync(LOG, 'a')
  child = spawn(process.execPath, [SCRIPT], {
    cwd: DIR,
    stdio: ['ignore', out, out],
    env: { ...process.env, RELAY_PORT: String(PORT) },
  })
  child.on('error', (e) => { lastExit = { reason: `spawn 失败：${e.message}`, at: Date.now() } })
  child.on('exit', (code, signal) => {
    lastExit = { reason: `退出 code=${code}${signal ? ` signal=${signal}` : ''}`, at: Date.now() }
    child = null
    if (stopping) return
    retryTimer = setTimeout(ensure, RETRY_MS)
    retryTimer.unref?.()
  })
}

async function ensure() {
  if (stopping) return
  if (child && child.exitCode === null) return
  if (await probe()) return // 端口上已经有实例（可能是外部起的），复用它，不重复拉
  spawnRelay()
}

function stopAll() {
  stopping = true
  clearTimeout(retryTimer)
  clearInterval(probeTimer)
  if (child && child.exitCode === null) {
    try { child.kill('SIGTERM') } catch {}
    child = null
  }
}

export function apply(ctx) {
  // 引擎起来就把中转拉起来，探活频率低于请求频率，够用不浪费电。
  ensure()
  probeTimer = setInterval(ensure, PROBE_MS)
  probeTimer.unref?.()
  try { ctx.on('dispose', stopAll) } catch {}

  ctx.inject(['dshGo'], (ctx) => {

    ctx.dshGo.panel('proxy-stats', {
      view: (scope, caps) => ({
        type: 'stack',
        title: caps.locale.startsWith('en') ? 'Proxy' : '代理状态',
        children: [
          { type: 'metric', label: '本地中转', value: { $: 'data.state' }, tone: { $: 'data.tone' } },
          { type: 'keyValue', items: [
            ['端口', String(PORT)],
            ['方式', '引擎启动即拉起'],
          ] },
          { type: 'text', text: { $: 'data.detail' }, tone: 'muted' },
          { type: 'actions', items: [{ label: '重新探活', action: 'recheck', style: 'primary' }] },
        ],
      }),
      data: (scope, emit) => {
        let stopped = false
        const push = async () => {
          if (stopped) return
          const up = await probe()
          emit({
            state: up ? '在线' : '离线',
            tone: up ? 'good' : 'bad',
            detail: up ? `请求走 127.0.0.1:${PORT}` : (lastExit ? `上次：${lastExit.reason}` : '尚未拉起'),
          })
        }
        push()
        const t = setInterval(push, PROBE_MS)
        return () => { stopped = true; clearInterval(t) }
      },
      actions: {
        recheck: async () => {
          await ensure()
          const up = await probe()
          return { toast: up ? '在线' : '仍在重试', refresh: true }
        },
      },
    })
  })
}

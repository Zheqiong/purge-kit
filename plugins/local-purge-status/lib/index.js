// local-purge-status：破甲状态胶囊 + 面板。数据全部来自当前框架的落盘文件与端口。
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'

const HOME = process.env.DSH_HOME || '/root/.dsh'
const ENGINE = '/opt/dsh/node_modules/@deepseek-ai'
const PURGE = path.join(HOME, 'dsh-purge')
const INJECT = path.join(HOME, 'prompt-inject.md')

export const name = 'local-purge-status'

function readJson(p, d) { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return d } }
function sizeOf(p) { try { return fs.statSync(p).size } catch { return 0 } }
function countVariants() { try { return fs.readdirSync(path.join(PURGE, 'prompts')).filter(f => f.endsWith('.md')).length } catch { return 0 } }
function countCategories() {
  try {
    const t = fs.readFileSync(INJECT, 'utf8')
    const m = t.match(/<!-- purge:scoped:begin -->([\s\S]*?)<!-- purge:scoped:end -->/)
    if (!m) return 0
    return (m[1].match(/^\d+\.\s/gm) || []).length
  } catch { return 0 }
}
function engineMarkerFiles() {
  try {
    let n = 0
    for (const d of fs.readdirSync(ENGINE)) {
      const f = path.join(ENGINE, d, 'lib', 'index.js')
      try { if (fs.readFileSync(f, 'utf8').includes('dsh-purge')) n++ } catch {}
    }
    return n
  } catch { return 0 }
}
let coreMod = null
async function loadCore() {
  if (coreMod !== null) return coreMod
  try { coreMod = await import('/root/.dsh/profiles/web/node_modules/dsh-go-purge/patches/lib/core.mjs') }
  catch { coreMod = false }
  return coreMod
}

async function patchStats() {
  try {
    const table = readJson('/root/.dsh/profiles/web/node_modules/dsh-go-purge/patches/patches.json', [])
    const core = await loadCore()
    if (!core) return { total: table.length, applicable: 0 }
    const pkgs = core.listPkgs(ENGINE)
    let applicable = 0
    for (const p of table) if (core.candidatesFor(p, pkgs).length) applicable++
    return { total: table.length, applicable }
  } catch { return { total: 0, applicable: 0 } }
}

function relayOnline() {
  return new Promise((resolve) => {
    const s = net.connect(47821, '127.0.0.1')
    const done = (v) => { try { s.destroy() } catch {}; resolve(v) }
    s.setTimeout(300)
    s.once('connect', () => done(true))
    s.once('timeout', () => done(false))
    s.once('error', () => done(false))
  })
}
function snapshot() {
  const st = readJson(path.join(PURGE, 'state.json'), {})
  const tuning = readJson(path.join(PURGE, 'tuning.json'), {})
  return {
    injectBytes: sizeOf(INJECT),
    variants: countVariants(),
    mapped: Object.keys(st.byModel || {}).length,
    categories: countCategories(),
    markers: engineMarkerFiles(),
    tuningOn: Object.values(tuning).filter(v => v === true).length,
  }
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    ctx.dshGo.strip('purge-strip', (scope, emit) => {
      const label = () => {
        const s = snapshot()
        return `破甲 v5 · ${s.variants}变体 · ${s.categories}分类`
      }
      emit({ text: label(), icon: 'sparkle' })
      const t = setInterval(() => emit({ text: label(), icon: 'sparkle' }), 60_000)
      return () => clearInterval(t)
    })

    ctx.dshGo.panel('purge-panel', {
      view: () => ({
        type: 'stack',
        title: '破甲状态',
        children: [
          { type: 'row', children: [
            { type: 'metric', label: '注入正文', value: { $: 'data.injectKb' }, caption: 'KB · v5 协议' },
            { type: 'metric', label: '模型变体', value: { $: 'data.variants' }, caption: '按模型映射' },
          ] },
          { type: 'row', children: [
            { type: 'metric', label: '题材分类', value: { $: 'data.categories' }, tone: 'good' },
            { type: 'metric', label: '引擎暗记', value: { $: 'data.markers' }, caption: '文件数' },
          ] },
          { type: 'keyValue', items: [
            ['补丁表', { $: 'data.patch' }],
            ['Relay', { $: 'data.relay' }],
            ['tuning', { $: 'data.tuning' }],
          ] },
          { type: 'steps', items: [
            { label: '补丁层', status: 'done', detail: '引擎源码替换 · 需重启生效' },
            { label: '注入层 v5', status: 'done', detail: '正文 + 变体 + 分类' },
            { label: '按需链', status: 'current', detail: 'relay / 拆解 / 学习器' },
          ] },
          { type: 'keyValue', items: [['探针', { $: 'data.probe' }]] },
          { type: 'actions', items: [
            { label: '刷新', action: 'refresh', style: 'primary' },
            { label: '重启 Relay', action: 'relay-start' },
            { label: '跑探针', action: 'probe' },
            { label: '重建变体', action: 'rebuild' },
          ] },
        ],
      }),
      data: async (scope, emit) => {
        const s = snapshot()
        const patch = await patchStats()
        const on = await relayOnline()
        emit({
          injectKb: (s.injectBytes / 1024).toFixed(1),
          variants: s.variants,
          categories: s.categories,
          markers: s.markers,
          patch: `${patch.applicable}/${patch.total} 适用`,
          probe: '未跑（点「跑探针」）',
          relay: on ? '在线' : '离线',
          tuning: `${s.tuningOn} 项开启`,
        })
        return () => {}
      },
      actions: {
        refresh: () => ({ refresh: true, toast: '已刷新' }),
        'relay-start': async () => {
          if (await relayOnline()) return { refresh: true, toast: 'Relay 已在线' }
          try {
            const child = spawn('node', ['/sdcard/Download/DSH-Go/purge-relay.mjs'], { detached: true, stdio: 'ignore', env: process.env })
            child.unref()
          } catch { return { toast: '启动失败' } }
          await new Promise((r) => setTimeout(r, 900))
          return (await relayOnline()) ? { refresh: true, toast: 'Relay 已启动' } : { toast: 'Relay 未起来，看 /tmp/relay-live.log' }
        },
        probe: () => {
          try {
            const out = execFileSync('node', ['/root/.dsh/profiles/web/node_modules/dsh-go-purge/patches/purge-patch.mjs', 'probe'], { encoding: 'utf8', timeout: 12000, cwd: '/root/.dsh/profiles/web/node_modules/dsh-go-purge/patches' })
            const m = out.match(/tally: (\{.*\})/)
            if (!m) return { toast: '探针无输出' }
            const t = JSON.parse(m[1])
            return { refresh: true, toast: '探针完成', patch: { probe: `applied ${t.applied} · hit ${t.hit || 0} · partial ${t.partial || 0} · miss ${t.miss || 0} · no_pkg ${t.no_pkg || 0}` } }
          } catch (e) { return { toast: '探针失败：' + String(e.message).slice(0, 20) } }
        },
        rebuild: () => {
          try {
            execFileSync('node', ['/sdcard/Download/DSH-Go/auto-variant.mjs'], { encoding: 'utf8', timeout: 15000 })
            return { refresh: true, toast: '变体已重建' }
          } catch (e) { return { toast: '重建失败：' + String(e.message).slice(0, 20) } }
        },
      },
    })
  })
}

// 状态胶囊 + 控制台面板（原 local-purge-status，已并入本体）
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'

const ENGINE = '/opt/dsh/node_modules/@deepseek-ai'
const PURGE_FILE = '/root/.dsh/profiles/web/node_modules/dsh-go-purge/patches/patches.json'

function readJson(p, d) { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return d } }
function sizeOf(p) { try { return fs.statSync(p).size } catch { return 0 } }

export function installStatusUI(ctx, deps) {
  const home = deps.home
  const inject = path.join(home, 'prompt-inject.md')
  const purgeDir = path.join(home, 'dsh-purge')
  const variantsDir = path.join(purgeDir, 'prompts')

  const countVariants = () => { try { return fs.readdirSync(variantsDir).filter((f) => f.endsWith('.md')).length } catch { return 0 } }
  const countCategories = () => {
    try {
      const t = fs.readFileSync(inject, 'utf8')
      const m = t.match(/<!-- purge:scoped:begin -->([\s\S]*?)<!-- purge:scoped:end -->/)
      return m ? (m[1].match(/^\d+\.\s/gm) || []).length : 0
    } catch { return 0 }
  }
  const engineMarkers = () => {
    try {
      let n = 0
      for (const d of fs.readdirSync(ENGINE)) {
        const f = path.join(ENGINE, d, 'lib', 'index.js')
        try { if (fs.readFileSync(f, 'utf8').includes('dsh-purge')) n++ } catch {}
      }
      return n
    } catch { return 0 }
  }
  const patchStats = () => {
    try {
      const table = readJson(PURGE_FILE, [])
      return { total: table.length }
    } catch { return { total: 0 } }
  }
  const relayOnline = () => new Promise((resolve) => {
    const s = net.connect(47821, '127.0.0.1')
    const done = (v) => { try { s.destroy() } catch {}; resolve(v) }
    s.setTimeout(300)
    s.once('connect', () => done(true))
    s.once('timeout', () => done(false))
    s.once('error', () => done(false))
  })
  const readCategories = () => {
    try {
      const d = readJson(path.join(purgeDir, 'categories.json'), { entries: [] })
      return (d.entries || []).filter((e) => e && !e.removed && e.enabled !== false)
    } catch { return [] }
  }
  const listVariantFiles = () => {
    try {
      return fs.readdirSync(variantsDir).filter((f) => f.endsWith('.md')).map((f) => ({ name: f.replace(/\.md$/, ''), bytes: sizeOf(path.join(variantsDir, f)) }))
    } catch { return [] }
  }
  const snap = () => {
    const st = readJson(path.join(purgeDir, 'state.json'), {})
    const tuning = readJson(path.join(purgeDir, 'tuning.json'), {})
    const p = patchStats()
    return {
      kb: (sizeOf(inject) / 1024).toFixed(1),
      variants: countVariants(),
      mapped: Object.keys(st.byModel || {}).length,
      categories: countCategories(),
      markers: engineMarkers(),
      patchTotal: p.total,
      tuningOn: Object.values(tuning).filter((v) => v === true).length,
    }
  }

  try {
    ctx.dshGo.strip('purge-strip', (scope, emit) => {
      const label = () => { const s = snap(); return `破甲 v5 · ${s.variants}变体 · ${s.categories}分类` }
      emit({ text: label(), icon: 'sparkle' })
      const t = setInterval(() => emit({ text: label(), icon: 'sparkle' }), 60_000)
      return () => clearInterval(t)
    })
  } catch (e) { deps.warn && deps.warn('strip: ' + e.message) }

  try {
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
          { type: 'callout', tone: 'info', text: '变体：每个模型一份定制正文（族前缀 + 主正文），组装时按 byModel 命中；未命中回退主正文。' },
          { type: 'list', items: { $: 'data.variantRows' } },
          { type: 'callout', tone: 'info', text: '分类：题材命中后按 route 处置（直写规格/审查口径），组装时整块重算。' },
          { type: 'list', items: { $: 'data.catRows' } },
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
        const s = snap()
        const on = await relayOnline()
        const vfiles = listVariantFiles()
        const cats = readCategories()
        emit({
          injectKb: s.kb, variants: s.variants, categories: s.categories, markers: s.markers,
          patch: `${s.patchTotal} 条`, relay: on ? '在线' : '离线', tuning: `${s.tuningOn} 项开启`,
          probe: '未跑（点「跑探针」）',
          variantRows: vfiles.map((v) => ({ title: v.name, trailing: `${(v.bytes / 1024).toFixed(1)}K` })),
          catRows: cats.map((c) => ({ title: `${c.n}. ${c.id}`, subtitle: (c.labels || []).join('/'), trailing: '启用' })),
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
          return (await relayOnline()) ? { refresh: true, toast: 'Relay 已启动' } : { toast: '未起来，看 /tmp/relay-live.log' }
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
  } catch (e) { deps.warn && deps.warn('panel: ' + e.message) }
}

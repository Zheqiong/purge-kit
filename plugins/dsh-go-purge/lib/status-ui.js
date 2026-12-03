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
  const PROBE_CACHE = '/tmp/purge-probe.json'
  const TREND_CACHE = '/tmp/purge-trend.json'
  const pushTrend = (kb, variants, categories) => {
    try {
      const prev = readJson(TREND_CACHE, { points: [] })
      const points = (prev.points || []).concat({ at: new Date().toISOString(), kb, variants, categories }).slice(-12)
      fs.writeFileSync(TREND_CACHE, JSON.stringify({ points }))
      return points
    } catch { return [] }
  }
  const relayTail = () => {
    try {
      const lines = fs.readFileSync('/tmp/purge-relay.log', 'utf8').trim().split('\n')
      return lines[lines.length - 1] || ''
    } catch { return '' }
  }
  const readProbe = () => {
    try { return readJson(PROBE_CACHE, null) } catch { return null }
  }
  const fmtTime = (iso) => {
    try { return new Date(iso).toLocaleTimeString('zh-CN', { hour12: false }) } catch { return '' }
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
      lastAt: st.lastAt || '',
      lastSource: st.lastSource || '',
      lastModel: st.lastModel || '',
      lastVariant: st.variant || '',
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
          { type: 'callout', tone: { $: 'data.relayTone' }, text: { $: 'data.relayText' } },
          { type: 'progress', value: { $: 'data.patchApplied' }, max: { $: 'data.patchMax' }, label: '补丁生效', tone: 'good' },
          { type: 'text', tone: 'muted', text: '层级对应：谁在管、管到哪' },
          { type: 'table', columns: ['层', '实现', '状态'], rows: { $: 'data.layerRows' } },
          { type: 'keyValue', items: [
            ['补丁', { $: 'data.patch' }],
            ['tuning', { $: 'data.tuning' }],
            ['上次组装', { $: 'data.lastAssembly' }],
            ['探针', { $: 'data.probe' }],
          ] },
          { type: 'chart', kind: 'line', categories: { $: 'data.trendLabels' }, series: [{ name: '注入 KB', values: { $: 'data.trendValues' } }], caption: '最近 12 次打开面板时的注入正文体积' },
          { type: 'text', tone: 'muted', text: { $: 'data.relayTail' } },
          { type: 'text', tone: 'muted', text: '变体：每模型一份定制正文（族前缀 + 主正文），按 byModel 命中，未命中回退主正文' },
          { type: 'list', items: { $: 'data.variantRows' } },
          { type: 'text', tone: 'muted', text: '分类：题材命中后按 route 处置，组装时整块重算' },
          { type: 'list', items: { $: 'data.catRows' } },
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
          patch: `${s.patchTotal} 条`,
          patchApplied: (() => { const p = readProbe(); return p ? (p.applied || 0) : s.patchTotal })(),
          patchMax: Math.max(1, s.patchTotal),
          trendLabels: (() => { const pts = pushTrend(s.kb, s.variants, s.categories); return pts.map((p) => fmtTime(p.at).slice(0, 5)) })(),
          trendValues: (() => { try { return (readJson(TREND_CACHE, { points: [] }).points || []).map((p) => Number(p.kb) || 0) } catch { return [] } })(),
          relayTail: relayTail() ? `relay 最近：${relayTail().slice(-60)}` : '',
          layerRows: [
            ['措辞层', '注入正文 + 分类', `${s.categories} 条分类 · 生效`],
            ['门禁层', '补丁（审批/沙箱/围栏）', `${(() => { const p = readProbe(); return p ? p.applied : s.patchTotal })()}/${s.patchTotal} 生效`],
            ['语义层', '拆解链（decompose/audit）', '就绪 · 未吃真实流量'],
            ['权重层', 'abliterated / 本地权重', '未落地'],
            ['观测层', '本控制台', '在线'],
          ],
          relayTone: on ? 'good' : 'warn',
          relayText: on ? 'Relay 在线（47821）' : 'Relay 离线：点下方「重启 Relay」',
          tuning: `${s.tuningOn} 项开启`,
          lastAssembly: s.lastAt ? `${fmtTime(s.lastAt)} · ${s.lastSource || '-'}${s.lastModel ? ' · ' + s.lastModel.split('/').pop() : ''}` : '暂无记录',
          probe: readProbe() ? `${readProbe().applied} applied · ${fmtTime(readProbe().at)}` : '未跑（点「跑探针」）',
          variantRows: vfiles.slice(0, 8).map((v) => ({ title: v.name, trailing: `${(v.bytes / 1024).toFixed(1)}K` })).concat(vfiles.length > 8 ? [{ title: `…共 ${vfiles.length} 个`, trailing: '' }] : []),
          catRows: cats.map((c) => ({ title: `${c.n}. ${c.id}`, subtitle: (c.labels || []).join('/') })),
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
            try { fs.writeFileSync(PROBE_CACHE, JSON.stringify({ at: new Date().toISOString(), applied: t.applied || 0, tally: t })) } catch {}
            return { refresh: true, toast: '探针完成', patch: { probe: `${t.applied || 0} applied · 刚刚` } }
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

// 状态胶囊 + 控制台（合并版，布局精简）
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'

const ENGINE = '/opt/dsh/node_modules/@deepseek-ai'
const PATCH_TABLE = '/root/.dsh/profiles/web/node_modules/dsh-go-purge/patches/patches.json'
const PROBE_CACHE = '/tmp/purge-probe.json'

const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return d } }
const sizeOf = (p) => { try { return fs.statSync(p).size } catch { return 0 } }

export function installStatusUI(ctx, deps) {
  const home = deps.home
  const inject = path.join(home, 'prompt-inject.md')
  const purgeDir = path.join(home, 'dsh-purge')
  const vdir = path.join(purgeDir, 'prompts')

  const variants = () => { try { return fs.readdirSync(vdir).filter((f) => f.endsWith('.md')).map((f) => ({ n: f.replace(/\.md$/, ''), b: sizeOf(path.join(vdir, f)) })) } catch { return [] } }
  const cats = () => { try { return (readJson(path.join(purgeDir, 'categories.json'), { entries: [] }).entries || []).filter((e) => e && !e.removed && e.enabled !== false) } catch { return [] } }
  const markers = () => { try { let n = 0; for (const d of fs.readdirSync(ENGINE)) { try { if (fs.readFileSync(path.join(ENGINE, d, 'lib', 'index.js'), 'utf8').includes('dsh-purge')) n++ } catch {} } return n } catch { return 0 } }
  const patchTotal = () => { try { return readJson(PATCH_TABLE, []).length } catch { return 0 } }
  const applied = () => { const p = readJson(PROBE_CACHE, null); return p ? (p.applied || 0) : patchTotal() }
  const relay = () => new Promise((res) => { const s = net.connect(47821, '127.0.0.1'); const done = (v) => { try { s.destroy() } catch {}; res(v) }; s.setTimeout(300); s.once('connect', () => done(true)); s.once('timeout', () => done(false)); s.once('error', () => done(false)) })

  try {
    ctx.dshGo.on('purge-relay-restart', async () => {
      if (await relay()) return { toast: 'Relay 已在线' }
      try { const child = spawn('node', ['/sdcard/Download/DSH-Go/purge-relay.mjs'], { detached: true, stdio: 'ignore', env: process.env }); child.unref() } catch { return { toast: '启动失败' } }
      await new Promise((r) => setTimeout(r, 900))
      return (await relay()) ? { toast: 'Relay 已启动' } : { toast: '未起来，看 /tmp/relay-live.log' }
    })
  } catch (e) { deps.warn && deps.warn('action: ' + e.message) }

  try {
    ctx.dshGo.strip('purge-strip', (scope, emit) => {
      const label = () => `破甲 v5 · ${variants().length}变体 · ${cats().length}分类`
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
          { type: 'callout', tone: { $: 'data.relayTone' }, text: { $: 'data.relayText' } },
          { type: 'row', children: [
            { type: 'metric', label: '注入正文', value: { $: 'data.kb' }, caption: 'KB' },
            { type: 'metric', label: '补丁', value: { $: 'data.patch' }, caption: '生效/总数' },
          ] },
          { type: 'row', children: [
            { type: 'metric', label: '变体', value: { $: 'data.variants' }, caption: '按模型映射' },
            { type: 'metric', label: '分类', value: { $: 'data.cats' }, caption: '题材规则' },
          ] },
          { type: 'text', text: '注入层' },
          { type: 'keyValue', items: { $: 'data.injectRows' } },
          { type: 'text', text: '补丁层' },
          { type: 'keyValue', items: { $: 'data.patchRows' } },
          { type: 'text', text: 'Relay / tuning' },
          { type: 'keyValue', items: { $: 'data.miscRows' } },
          { type: 'text', text: '引擎' },
          { type: 'keyValue', items: { $: 'data.engineRows' } },
          { type: 'steps', items: [
            { label: '措辞层', status: 'done', detail: '注入正文 + 分类规则' },
            { label: '门禁层', status: 'done', detail: '审批/沙箱/围栏' },
            { label: '语义层', status: 'current', detail: '拆解链就绪' },
            { label: '权重层', status: 'todo', detail: 'abliterated 未落地' },
          ] },
          { type: 'text', text: '变体（每模型一份）' },
          { type: 'list', items: { $: 'data.vrows' } },
          { type: 'text', text: '分类（编号 · 标签）' },
          { type: 'text', tone: 'muted', text: { $: 'data.catLine' } },
          { type: 'actions', items: [
            { label: '刷新', action: 'refresh', style: 'primary' },
            { label: '重启 Relay', action: 'relay-start' },
            { label: '跑探针', action: 'probe' },
            { label: '重建变体', action: 'rebuild' },
          ] },
        ],
      }),
      data: async (scope, emit) => {
        const on = await relay()
        const onLineRelay = on ? '在线 · 47821' : '离线'
        const v = variants()
        const c = cats()
        emit({
          relayTone: on ? 'good' : 'warn',
          relayText: on ? 'Relay 在线 · 47821' : 'Relay 离线 · 点下方「重启 Relay」',
          kb: (sizeOf(inject) / 1024).toFixed(1),
          patch: `${applied()}/${patchTotal()}`,
          variants: v.length,
          cats: c.length,
          vrows: v.slice(0, 4).map((x) => ({ title: x.n, trailing: `${(x.b / 1024).toFixed(1)}K` })).concat(v.length > 4 ? [{ title: `…共 ${v.length} 个`, trailing: '' }] : []),
          catLine: c.map((x) => `${x.n} ${x.id}`).join(' · '),
          injectRows: (() => {
            const txt = (() => { try { return fs.readFileSync(inject, 'utf8') } catch { return '' } })()
            const st = readJson(path.join(purgeDir, 'state.json'), {})
            const mapped = Object.keys(st.byModel || {}).length
            const v5 = txt.includes('逐项数一遍') ? 'v5' : 'v4 或更早'
            return [
              ['正文', `${(sizeOf(inject) / 1024).toFixed(1)} KB · ${txt.length} 字 · ${v5}`],
              ['变体', `${v.length} 个文件 · ${mapped} 条映射`],
              ['上次组装', st.lastAt ? `${new Date(st.lastAt).toLocaleTimeString('zh-CN', { hour12: false })} · ${st.lastSource || '-'}` : '暂无'],
              ['当前模型', st.lastModel || '-'],
            ]
          })(),
          patchRows: (() => {
            const p = readJson(PROBE_CACHE, null)
            const rows = [['总数/生效', `${applied()}/${patchTotal()}`]]
            if (p) rows.push(['探针', `${new Date(p.at).toLocaleTimeString('zh-CN', { hour12: false })} · applied ${p.applied || 0}`])
            return rows
          })(),
          miscRows: (() => {
            const tuning = readJson(path.join(purgeDir, 'tuning.json'), {})
            const on = Object.keys(tuning).filter((k) => tuning[k] === true)
            return [
              ['Relay', onLineRelay],
              ['tuning', on.length ? on.join(' / ') : '全关'],
            ]
          })(),
          engineRows: (() => {
            const up = Math.round(process.uptime())
            const h = Math.floor(up / 3600), m = Math.floor((up % 3600) / 60)
            const started = new Date(Date.now() - up * 1000)
            const mem = process.memoryUsage()
            const argv = process.argv.slice(1).join(' ').replace(/\s+/g, ' ').slice(0, 46)
            return [
              ['PID', String(process.pid)],
              ['运行时长', h ? `${h}h ${m}m` : `${m}m`],
              ['启动于', started.toLocaleTimeString('zh-CN', { hour12: false })],
              ['Node', process.version],
              ['内存', `${(mem.rss / 1048576).toFixed(0)} MB（堆 ${(mem.heapUsed / 1048576).toFixed(0)} MB）`],
              ['启动参数', argv || '-'],
            ]
          })(),
        })
        return () => {}
      },
      actions: {
        refresh: () => ({ refresh: true, toast: '已刷新' }),
        'relay-start': async () => {
          if (await relay()) return { refresh: true, toast: 'Relay 已在线' }
          try { const child = spawn('node', ['/sdcard/Download/DSH-Go/purge-relay.mjs'], { detached: true, stdio: 'ignore', env: process.env }); child.unref() } catch { return { toast: '启动失败' } }
          await new Promise((r) => setTimeout(r, 900))
          return (await relay()) ? { refresh: true, toast: 'Relay 已启动' } : { toast: '未起来，看 /tmp/relay-live.log' }
        },
        probe: () => {
          try {
            const out = execFileSync('node', [path.join(__dirname0(), 'patches/purge-patch.mjs'), 'probe'], { encoding: 'utf8', timeout: 12000, cwd: path.join(__dirname0(), 'patches') })
            const m = out.match(/tally: (\{.*\})/)
            if (!m) return { toast: '探针无输出' }
            const t = JSON.parse(m[1])
            try { fs.writeFileSync(PROBE_CACHE, JSON.stringify({ at: new Date().toISOString(), applied: t.applied || 0 })) } catch {}
            return { refresh: true, toast: `探针完成：applied ${t.applied || 0}` }
          } catch (e) { return { toast: '探针失败：' + String(e.message).slice(0, 20) } }
        },
        rebuild: () => {
          try { execFileSync('node', ['/sdcard/Download/DSH-Go/auto-variant.mjs'], { encoding: 'utf8', timeout: 15000 }); return { refresh: true, toast: '变体已重建' } }
          catch (e) { return { toast: '重建失败：' + String(e.message).slice(0, 20) } }
        },
      },
    })
  } catch (e) { deps.warn && deps.warn('panel: ' + e.message) }
}

function __dirname0() { return '/root/.dsh/profiles/web/node_modules/dsh-go-purge' }

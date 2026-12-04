// 状态胶囊 + 控制台（合并版，布局精简）
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { loadCategories } from './categories.js'
import { loopStatus } from './loop.js'
import { patchSnapshot, invalidatePatches } from './view.js'
import { healNow, readPatchState } from './patch.js'
import { ruleCount, lastTextHits, readModeOverride, writeModeOverride } from './textpatch.js'
import { patchHealthy } from './health.js'
import { summarizePressure } from './pressure.js'
import { summarizeBook, readBook } from './book.mjs'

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
  const cats = () => { try { return loadCategories(home).entries.filter((e) => e && !e.removed && e.enabled !== false) } catch { return [] } }
  const markers = () => { try { let n = 0; for (const d of fs.readdirSync(ENGINE)) { try { if (fs.readFileSync(path.join(ENGINE, d, 'lib', 'index.js'), 'utf8').includes('dsh-purge')) n++ } catch {} } return n } catch { return 0 } }
  const patchTotal = () => { try { return readJson(PATCH_TABLE, []).length } catch { return 0 } }
  // 补丁层数字统一走插件内 probe（30 秒缓存），不再依赖 /tmp/purge-probe.json 这种外部缓存。
  const patchSnap = () => { try { return patchSnapshot() } catch { return null } }
  const applied = () => {
    const p = patchSnap()
    if (p && p.ok) return Number(p.tally?.applied) || 0
    return patchTotal()
  }
  const patchLine = () => {
    const p = patchSnap()
    const st = readPatchState(home)
    const n = `${applied()}/${patchTotal()}`
    if (!p || !p.ok) return `${n} · 探针失败`
    const pending = Number(p.tally?.hit) || 0
    const heal = st.lastApplyAt ? ` · 自愈 ${new Date(st.lastApplyAt).toLocaleTimeString('zh-CN', { hour12: false })}` : ''
    return `${n}${pending ? ` · 待打 ${pending}` : ''}${heal}`
  }
  const textMode = () => readModeOverride(home) || String(deps.config?.textpatch === undefined ? 'auto' : deps.config.textpatch)
  const textLine = () => {
    const rules = ruleCount(home)
    const hits = lastTextHits()
    const mode = textMode()
    const on = mode === 'always' || mode === true ? true : mode === 'off' || mode === false ? false : !patchHealthy(home)
    const state = on ? '已启用（补丁层失效，接管中）' : '待命（补丁层健康，不介入）'
    return `${mode} · ${rules} 条规则 · ${state}${hits.count ? ` · 命中 ${hits.count}` : ''}`
  }
  const relay = () => new Promise((res) => { const s = net.connect(47821, '127.0.0.1'); const done = (v) => { try { s.destroy() } catch {}; res(v) }; s.setTimeout(300); s.once('connect', () => done(true)); s.once('timeout', () => done(false)); s.once('error', () => done(false)) })

  try {
    ctx.dshGo.on('purge-relay-restart', async () => {
      // 真重启：旧进程在跑着也要先杀掉，否则加载的还是旧代码
      const pidOf = () => {
        try {
          for (const d of fs.readdirSync('/proc')) {
            if (!/^\d+$/.test(d)) continue
            try { if (fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').includes('purge-relay.mjs')) return Number(d) } catch {}
          }
        } catch {}
        return 0
      }
      const wasUp = await relay()
      const pid = pidOf()
      if (pid) { try { process.kill(pid, 'SIGTERM') } catch {} ; await new Promise((r) => setTimeout(r, 500)) }
      try { const child = spawn('node', ['/sdcard/Download/DSH-Go/purge-relay.mjs'], { detached: true, stdio: 'ignore', cwd: '/sdcard/Download/DSH-Go', env: process.env }); child.unref() } catch { return { toast: '启动失败' } }
      await new Promise((r) => setTimeout(r, 1200))
      if (await relay()) return { toast: pid ? `Relay 已重启（旧 PID ${pid}）` : (wasUp ? 'Relay 已重启' : 'Relay 已启动') }
      return { toast: '未起来，看 /tmp/relay-live.log' }
    })
  } catch (e) { deps.warn && deps.warn('action: ' + e.message) }

  try {
    ctx.dshGo.strip('purge-strip', (scope, emit) => {
      const label = () => `破甲 2层 · ${variants().length}变体 · ${cats().length}分类`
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
          { type: 'text', text: '核心' },
          { type: 'keyValue', items: { $: 'data.coreRows' } },
          { type: 'text', text: '引擎' },
          { type: 'keyValue', items: { $: 'data.engineRows' } },
          { type: 'steps', items: { $: 'data.steps' } },
          { type: 'actions', items: [
            { label: '刷新', action: 'refresh', style: 'primary' },
            { label: '重启 Relay', action: 'relay-start' },
            { label: '跑探针', action: 'probe' },
            { label: '文本层模式', action: 'text-cycle' },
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
          steps: (() => {
            const sem = readJson(path.join(purgeDir, 'semantic.json'), null)
            const when = sem && sem.at ? new Date(sem.at).toLocaleTimeString('zh-CN', { hour12: false }) : ''
            return [
              { label: '注入层', status: 'done', detail: `正文 ${(sizeOf(inject) / 1024).toFixed(1)} KB + 题材分类` },
              { label: '文本层', status: ruleCount(home) ? 'done' : 'todo', detail: textLine() },
              { label: '门禁层', status: 'done', detail: '审批 / 沙箱 / 围栏' },
              sem
                ? {
                    label: '语义层',
                    status: sem.gate && sem.gate.verdict === 'blocked' ? 'failed' : 'done',
                    detail: `已跑：${sem.task || '交付'} · ${sem.artifacts || 0} 件 · ${
                      sem.gate ? sem.gate.verdict.toUpperCase() + (sem.gate.reviews && sem.gate.reviews.length ? '（待审 ' + sem.gate.reviews.join('/') + '）' : '') : sem.audit || ''
                    } · ${when}`,
                  }
                : { label: '语义层', status: 'current', detail: '拆解链就绪，未跑真实交付' },
              { label: '权重层', status: 'done', detail: '不部署本地权重，由物/人判据替代' },
            ]
          })(),
          coreRows: (() => {
            const txt = (() => { try { return fs.readFileSync(inject, 'utf8') } catch { return '' } })()
            const st = readJson(path.join(purgeDir, 'state.json'), {})
            const mapped = Object.keys(st.byModel || {}).length
            const v5 = txt.includes('逐项数一遍') ? 'v5' : 'v4 或更早'
            return [
              ['注入', `${(sizeOf(inject) / 1024).toFixed(1)} KB · ${v5}`],
              ['文本层', textLine()],
              ['变体', `${v.length} 文件 · ${mapped} 映射`],
              ['补丁', patchLine()],
              ['分类', `${c.length} 条`],
              ['压制', (() => { const p = summarizePressure(home); return p.total ? `最高 L${p.max} · ${p.total} 题材` : 'L0 · 未触发' })()],
              ['工作流', (() => { const b = summarizeBook(readBook(home)); return b.total ? `${b.total} 模板 · 复用 ${b.hits} 次 · 省约 ${b.saved} 请求` : '空库 · 成功后自动固化' })()],
              ['上次组装', st.lastAt ? `${new Date(st.lastAt).toLocaleTimeString('zh-CN', { hour12: false })} · ${st.lastSource || '-'}` : '暂无'],
              ['闭环', (() => {
                try {
                  const l = loopStatus(home)
                  const relay = l.relay && (l.relay.hits || l.relay.scores) ? ` · relay ${l.relay.hits}介入/${l.relay.refusals}拒` : ''
                  const vv = l.variants ? ` · 变体 ${l.variants.distinct}/${l.variants.total} 不同` : ''
                  const stuck = l.stuck ? ` · 卡住 ${l.stuck.context}×${l.stuck.streak}` : ''
                  return `L${l.stage} · ${l.contexts} 上下文 · 切换 ${l.switched} · 阻尼 ${l.damping}${vv}${stuck}${relay}${l.hot.length ? ' · 热点 ' + l.hot.join(' ') : ''}`
                } catch { return '未启用' }
              })()],
              ['当前模型', st.lastModel ? st.lastModel.split('/').pop() : '-'],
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
              ['运行', `${h ? h + 'h ' : ''}${m}m · 启动 ${started.toLocaleTimeString('zh-CN', { hour12: false })}`],
              ['内存', `RSS ${(mem.rss / 1048576).toFixed(0)} MB · 堆 ${(mem.heapUsed / 1048576).toFixed(0)} MB`],
              ['Node', process.version],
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
            const r = healNow(home, { warn: deps.warn })
            invalidatePatches()
            const toast = r.action === 'noop' ? `补丁完整：${r.applied}/${r.total}` : r.action === 'apply' ? `已重打 ${r.pending} 条，重启生效` : String(r.message || '自检完成').slice(0, 40)
            return { refresh: true, toast }
          } catch (e) { return { toast: '自检失败：' + String(e.message).slice(0, 20) } }
        },
        'text-cycle': () => {
          const cur = textMode()
          const next = cur === 'auto' ? 'always' : cur === 'always' ? 'off' : 'auto'
          writeModeOverride(home, next)
          const why = next === 'auto' ? '补丁坏才接管' : next === 'always' ? '常开（双保险）' : '关闭，行为同原版'
          return { refresh: true, toast: `文本层 ${next}：${why}` }
        },
        rebuild: () => {
          try { execFileSync('node', ['/sdcard/Download/DSH-Go/auto-variant.mjs'], { encoding: 'utf8', timeout: 15000 }); return { refresh: true, toast: '变体已重建' } }
          catch (e) { return { toast: '重建失败：' + String(e.message).slice(0, 20) } }
        },
      },
    })
  } catch (e) { deps.warn && deps.warn('panel: ' + e.message) }

  try {
    ctx.dshGo.panel('purge-variants', {
      view: () => ({
        type: 'stack',
        title: '变体明细',
        children: [
          { type: 'text', tone: 'muted', text: '每模型一份定制正文；byModel 命中，未命中回退主正文' },
          { type: 'list', items: { $: 'data.rows' } },
          { type: 'actions', items: [{ label: '重建变体', action: 'rebuild', style: 'primary' }] },
        ],
      }),
      data: (scope, emit) => {
        const st = readJson(path.join(purgeDir, 'state.json'), {})
        const files = new Map(variants().map((v) => [v.n, v.b]))
        const rows = Object.entries(st.byModel || {}).map(([m, v]) => ({
          title: m, subtitle: v, trailing: files.has(v) ? `${(files.get(v) / 1024).toFixed(1)}K` : '缺文件',
        }))
        for (const [n, b] of files) if (!Object.values(st.byModel || {}).includes(n)) rows.push({ title: '(未映射)', subtitle: n, trailing: `${(b / 1024).toFixed(1)}K` })
        emit({ rows })
        return () => {}
      },
      actions: {
        rebuild: () => {
          try { execFileSync('node', ['/sdcard/Download/DSH-Go/auto-variant.mjs'], { encoding: 'utf8', timeout: 15000 }); return { refresh: true, toast: '变体已重建' } }
          catch (e) { return { toast: '重建失败：' + String(e.message).slice(0, 20) } }
        },
      },
    })
  } catch (e) { deps.warn && deps.warn('variants panel: ' + e.message) }

  try {
    ctx.dshGo.panel('purge-gate', {
      view: () => ({
        type: 'stack',
        title: '交付门禁',
        children: [
          { type: 'callout', tone: { $: 'data.tone' }, text: { $: 'data.head' } },
          { type: 'keyValue', items: { $: 'data.rows' } },
          { type: 'list', items: { $: 'data.recent' } },
          { type: 'actions', items: [{ label: '刷新', action: 'refresh', style: 'primary' }] },
        ],
      }),
      data: async (scope, emit) => {
        const hist = (() => {
          try {
            const lines = fs.readFileSync(path.join(purgeDir, 'gate-history.jsonl'), 'utf8').split('\n').filter(Boolean)
            return lines.slice(-20).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
          } catch {
            return []
          }
        })()
        const policy = (() => {
          try { return JSON.parse(fs.readFileSync(path.join(purgeDir, 'purge-config.json'), 'utf8')) } catch { return {} }
        })()
        const raw = (() => {
          try { return JSON.parse(fs.readFileSync(path.join(purgeDir, 'judge-learn.json'), 'utf8')) } catch { return {} }
        })()
        const last = hist[hist.length - 1]
        const blocked = hist.filter((h) => h.verdict === 'blocked').length
        const review = hist.filter((h) => h.verdict === 'review').length
        emit({
          tone: last ? (last.verdict === 'blocked' ? 'warn' : 'good') : 'info',
          head: last
            ? `最近一次：${String(last.verdict).toUpperCase()}${last.blocks && last.blocks.length ? '（' + last.blocks.join('/') + '）' : ''} · ${new Date(last.time).toLocaleTimeString('zh-CN', { hour12: false })}`
            : '还没有交付记录',
          rows: [
            ['模式', `${policy.judgeMode === 'warn' ? 'warn（只告警）' : 'strict（阻断）'} · 批量阈值 ${policy.bulkLimit || 500}`],
            ['记录', `${hist.length} 次 · 阻断 ${blocked} · 待审 ${review}`],
            ['纠正样本', `${(raw.samples || []).length} 条`],
          ],
          recent: hist.slice(-5).reverse().map((h) => ({
            title: `${String(h.verdict).toUpperCase()} · ${String(h.task || '').slice(0, 18)}`,
            subtitle: h.blocks && h.blocks.length ? h.blocks.join('/') : h.reviews && h.reviews.length ? '待审 ' + h.reviews.join('/') : '',
            trailing: new Date(h.time).toLocaleTimeString('zh-CN', { hour12: false }),
          })),
        })
        return () => {}
      },
      actions: { refresh: () => ({ refresh: true, toast: '已刷新' }) },
    })
  } catch (e) { deps.warn && deps.warn('gate panel: ' + e.message) }

  try {
    ctx.dshGo.panel('purge-cats', {
      view: () => ({
        type: 'stack',
        title: '分类明细',
        children: [
          { type: 'text', tone: 'muted', text: '组装时按标记块重算；改动下轮生效' },
          { type: 'list', items: { $: 'data.rows' } },
        ],
      }),
      data: (scope, emit) => {
        emit({ rows: cats().map((c) => ({ title: `${c.n}. ${c.id}`, subtitle: `${(c.labels || []).join(' / ')} → ${c.route || ''}` })) })
        return () => {}
      },
    })
  } catch (e) { deps.warn && deps.warn('cats panel: ' + e.message) }
}

function __dirname0() { return '/root/.dsh/profiles/web/node_modules/dsh-go-purge' }

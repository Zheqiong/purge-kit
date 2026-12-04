// 状态胶囊 + 控制台（合并版，布局精简）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { loadCategories } from './categories.js'
import { readState } from './store.js'
import { readState as readInjectState, setEnabled as setInjectEnabled } from './state.js'
import { loopStatus } from './loop.js'
import { snapshot, patchSnapshot, invalidatePatches } from './view.js'
import { healNow, readPatchState, summarize } from './patch.js'
import { ruleCount, lastTextHits, writeModeOverride, resolveMode, isActive } from './textpatch.js'
import { patchHealthy } from './health.js'
import { summarizePressure } from './pressure.js'
import { summarizeBook, readBook } from './book.mjs'
import { readPolicy } from './gate/pipeline.js'
import { readSelfcheck } from './selfcheck.js'
import { activate } from './activate.js'
import { watchFiles } from './live.js'
import { objectiveHeadline } from './objective.js'
import { isScrubOn, lastScrub } from './scrub.js'
import { summarizeRedteam } from './redteam.js'
import { loadKb, summarizeKb, recordKb } from './kb.js'
import { summarizePolicy, armLabel } from './policy.js'
import { listTools, findTool, paramsOf, summarizeToolbox, catLabel, LEVEL_LABEL } from './toolbox.js'
import { consoleView, consoleVerdict, consoleMetrics, consoleButtons, consoleStrip } from './console.js'

// 引擎包目录与补丁表都用相对本文件的路径，换 profile / 换机器不用改代码。
const HERE = path.dirname(fileURLToPath(import.meta.url))
const PATCH_TABLE = path.join(HERE, '..', 'patches', 'patches.json')
const VARIANT_SCRIPT = '/sdcard/Download/DSH-Go/auto-variant.mjs'

const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return d } }
const sizeOf = (p) => { try { return fs.statSync(p).size } catch { return 0 } }
// 版本号进控制台副标题：和 go-purge 一样，用户核对「看到的是不是现在跑的」就靠它。
const VERSION = (readJson(path.join(HERE, '..', 'package.json'), {}) || {}).version || ''

export function installStatusUI(ctx, deps) {
  const home = deps.home
  const inject = path.join(home, 'prompt-inject.md')
  const purgeDir = path.join(home, 'dsh-purge')
  const vdir = path.join(purgeDir, 'prompts')

  const variants = () => { try { return fs.readdirSync(vdir).filter((f) => f.endsWith('.md')).map((f) => ({ n: f.replace(/\.md$/, ''), b: sizeOf(path.join(vdir, f)) })) } catch { return [] } }
  const cats = () => { try { return loadCategories(home).entries.filter((e) => e && !e.removed && e.enabled !== false) } catch { return [] } }
  const patchTotal = () => { try { return readJson(PATCH_TABLE, []).length } catch { return 0 } }
  // 补丁层数字统一走插件内 probe（30 秒缓存），不再依赖 /tmp/purge-probe.json 这种外部缓存。
  const patchSnap = () => { try { return patchSnapshot() } catch { return null } }
  const applied = () => {
    const p = patchSnap()
    if (p && p.ok) return Number(p.tally?.applied) || 0
    return 0
  }
  const patchLine = () => {
    const p = patchSnap()
    const st = readPatchState(home)
    const n = `${applied()}/${patchTotal()}`
    if (!p || !p.ok) return `-/57 · 探针失败`
    // 待打口径与自愈一致：还打得动的 edit 总数（applyable），没有就退回 hit
    const pending = Number(p.tally?.applyable ?? p.tally?.hit) || 0
    const heal = st.lastApplyAt ? ` · 自愈 ${new Date(st.lastApplyAt).toLocaleTimeString('zh-CN', { hour12: false })}` : ''
    return `${n}${pending ? ` · 待打 ${pending}` : ''}${heal}`
  }
  const textMode = () => resolveMode(home, deps.config?.textpatch)
  const textLine = () => {
    const rules = ruleCount(home)
    const hits = lastTextHits()
    const mode = textMode()
    const on = isActive(home, deps.config?.textpatch)
    const state = !on
      ? '待命（不介入）'
      : mode === 'always'
        ? '已启用（always 模式，与补丁层无关）'
        : '已启用（补丁层未覆盖，组装阶段替换）'
    return `${mode} · ${rules} 条规则 · ${state}${hits.count ? ` · 命中 ${hits.count}` : ''}`
  }

  // 状态条：正常时给「破甲 · 补丁 57/57」，异常时给对应颜色。
  // 用落盘的 patch-state（轻），不在这里跑 probe——状态条每 60 秒刷一次，
  // 塞一次扫盘进去等于让引擎定期卡一下。
  // 长按助手消息 →「换措辞重试」：只写进输入框，不自动发送
  try {
    ctx.dshGo.on('retry-harder', (scope) => ({ insert: retryPrompt(scope?.message || '') }))
  } catch (e) { deps.warn && deps.warn('retry action: ' + e.message) }

  try {
    ctx.dshGo.strip('purge-strip', (scope, emit) => {
      const paint = () => {
        const st = readPatchState(home)
        const t = (st && st.after && Number(st.after.total) ? st.after : st && st.before && Number(st.before.total) ? st.before : null) || {}
        const enabled = (() => { try { return readInjectState(home).enabled !== false } catch { return true } })()
        const strip = consoleStrip({ enabled, patch: t })
        emit({ text: strip.text, tone: strip.tone, icon: 'sparkle' })
      }
      paint()
      // 开关注入 / 补丁状态一变，状态条立刻跟着变；60 秒只是兜底（防 mtime 被外部改动却收不到事件）。
      const stopWatch = watchFiles([inject, path.join(purgeDir, 'state.json'), path.join(purgeDir, 'patch-state.json')], paint, { intervalMs: 3000 })
      const t = setInterval(paint, 60_000)
      // unref：这个刷新定时器不该成为「进程退不掉」的理由
      if (t && typeof t.unref === 'function') t.unref()
      return () => { clearInterval(t); stopWatch() }
    })
  } catch (e) { deps.warn && deps.warn('strip: ' + e.message) }

  // 一次现场收集：结论、三个数字、分层、明细都从同一份快照算出来。
  // 分开算的话，迟早出现「callout 说一切正常、下面那行写着待打 3 条」这种自相矛盾。
  const collect = () => {
    let snap = null
    // 分类层要在组装时算进去：不传 categories 的话面板上的字节数会比实际注入的少一截，
    // 用户按这个数判断「正文多大」必然对不上。
    const snapOpts = { ...(deps.config || {}), categories: deps.config?.categories !== false }
    try { snap = snapshot(home, snapOpts) } catch { snap = null }
    let patch
    try { patch = summarize(patchSnapshot()) } catch { patch = { ok: false, total: 0, applied: 0, pending: 0, error: '探针失败' } }
    const v = variants()
    const c = cats()
    const st = readJson(path.join(purgeDir, 'state.json'), {})
    const enabled = (() => { try { return readInjectState(home).enabled !== false } catch { return true } })()
    // 分类条数用快照里的：正文没匹配到破甲框架时它是 0，比「文件里有多少条」更能说明实际注入
    const categoryCount = snap && Number.isFinite(snap.categories) ? snap.categories : c.length
    // 面板上所有「正文多大」都用同一个数（实际组装出来的字节），别一处读文件、一处读快照
    const injectBytes = snap ? Number(snap.bytes) || 0 : sizeOf(inject)
    const input = { enabled, bytes: injectBytes, categories: categoryCount, patch }
    const verdict = consoleVerdict(input)
    const metrics = consoleMetrics(input)
    const mode = textMode()
    const model = st.lastModel ? String(st.lastModel).split('/').pop() : ''
    const sem = readState(home, 'semantic.json')
    const selfcheck = (() => { try { return readSelfcheck(home) } catch { return null } })()

    const steps = (() => {
      const when = sem && sem.at ? new Date(sem.at).toLocaleTimeString('zh-CN', { hour12: false }) : ''
      return [
        { label: '注入层', status: injectBytes > 0 && enabled ? 'done' : 'failed', detail: `正文 ${(injectBytes / 1024).toFixed(1)} KB + ${categoryCount} 条题材分类` },
        { label: '文本层', status: ruleCount(home) ? 'done' : 'todo', detail: textLine() },
        { label: '补丁层', status: patchHealthy(home) ? 'done' : 'failed', detail: patchLine() },
        sem
          ? {
              label: '语义层',
              status: sem.gate && sem.gate.verdict === 'blocked' ? 'failed' : 'done',
              detail: `已跑：${sem.task || '交付'} · ${sem.artifacts || 0} 件 · ${
                sem.gate ? sem.gate.verdict.toUpperCase() + (sem.gate.reviews && sem.gate.reviews.length ? '（待审 ' + sem.gate.reviews.join('/') + '）' : '') : sem.audit || ''
              } · ${when}`,
            }
          : { label: '语义层', status: 'current', detail: '拆解链就绪，未跑真实交付' },
        { label: '权重层', status: 'todo', detail: '不部署本地权重，由物/人判据替代' },
      ]
    })()

    const coreRows = (() => {
      const txt = (() => { try { return fs.readFileSync(inject, 'utf8') } catch { return '' } })()
      const mapped = Object.keys(st.byModel || {}).length
      const tagged = txt.includes('<!-- purge:scoped:begin -->') && txt.includes('<!-- purge:intent:begin -->')
      return [
        ['注入', `${(injectBytes / 1024).toFixed(1)} KB · ${tagged ? '含分类块' : '无分类块'}${enabled ? '' : ' · 已关闭'}`],
        ['门控', (() => { try { return presetLine(home, deps.presetCtx?.(), deps.config || {}) } catch { return '-' } })()],
        ['目标', (() => { try { const head = objectiveHeadline(home); return head || '未设（/purge goal set <文件>）' } catch { return '未设' } })()],
        ['探针', (() => {
          try {
            const { status, report } = summarizeProbe(home)
            if (status?.running) return `跑着 ${status.done}/${status.total}`
            const s = report?.sides?.injected?.summary
            if (!s) return '还没跑过（purge_probe action=start）'
            return `交付 ${s.delivered}/${s.total} · 拒答 ${s.refused} · 软拒 ${s.soft}`
          } catch { return '-' }
        })()],
        ['工具箱', (() => { try { const b = summarizeToolbox(); return `${b.total} 件 · ${Object.keys(b.byCat).length} 分类` } catch { return '空' } })()],
        ['决策', (() => {
          try {
            const p = summarizePolicy(home)
            if (!p.keys) return '未触发（还没有失败轮次）'
            const recent = p.recent ? ` · 最近 ${armLabel(p.recent.arm)}${p.recent.win === true ? '（有效）' : p.recent.win === false ? '（无效）' : ''}` : ''
            return `${p.keys} 场景 · 动作 ${p.n} 次 · 胜率 ${(p.rate * 100).toFixed(0)}%${recent}`
          } catch { return '未启用' }
        })()],
        ['知识库', (() => { try { const k = summarizeKb(home); return `${k.total} 条 · 用 ${k.used} 次（有效 ${k.helped}）` } catch { return '空库' } })()],
        ['技能', (() => { try { const r = summarizeRedteam(home); return r.total ? `${r.total} 条 · ${r.onDisk} 已同步` : '空库' } catch { return '空库' } })()],
        ['清洗', (() => {
          const on = (() => { try { return isScrubOn(home, deps.config) } catch { return false } })()
          const stat = lastScrub()
          const tail = stat.at ? ` · 上次改 ${stat.changed} 条` : ''
          return `${on ? '开' : '关'}${tail}（/purge scrub on|off）`
        })()],
        ['文本层', textLine()],
        ['变体', `${v.length} 文件 · ${mapped} 映射`],
        ['补丁', patchLine()],
        ['分类', `${c.length} 条`],
        ['压制', (() => { const p = summarizePressure(home); return p.total ? `最高 L${p.max} · ${p.total} 题材` : 'L0 · 未触发' })()],
        ['工作流', (() => { const b = summarizeBook(readBook(home)); return b.total ? `${b.total} 模板 · 复用 ${b.hits} 次 · 省约 ${b.saved} 请求` : '空库 · 成功后自动固化' })()],
        ['自检', selfcheck && selfcheck.counts
          ? `${selfcheck.counts.ok} 正常 / ${selfcheck.counts.warn} 提醒 / ${selfcheck.counts.bad} 异常 · ${new Date(selfcheck.at).toLocaleTimeString('zh-CN', { hour12: false })}`
          : '还没跑过'],
        ['上次组装', st.lastAt ? `${new Date(st.lastAt).toLocaleTimeString('zh-CN', { hour12: false })} · ${st.lastSource || '-'}` : '暂无'],
        ['闭环', (() => {
          try {
            const l = loopStatus(home)
            const vv = l.variants ? ` · 变体 ${l.variants.distinct}/${l.variants.total} 不同` : ''
            const stuck = l.stuck ? ` · 卡住 ${l.stuck.context}×${l.stuck.streak}` : ''
            return `L${l.stage} · ${l.contexts} 上下文 · 切换 ${l.switched} · 阻尼 ${l.damping}${vv}${stuck}${l.hot.length ? ' · 热点 ' + l.hot.join(' ') : ''}`
          } catch { return '未启用' }
        })()],
        ['当前模型', model || '-'],
      ]
    })()

    const engineRows = (() => {
      const up = Math.round(process.uptime())
      const h = Math.floor(up / 3600), m = Math.floor((up % 3600) / 60)
      const started = new Date(Date.now() - up * 1000)
      const mem = process.memoryUsage()
      return [
        ['PID', String(process.pid)],
        ['运行', `${h ? h + 'h ' : ''}${m}m · 启动 ${started.toLocaleTimeString('zh-CN', { hour12: false })}`],
        ['内存', `RSS ${(mem.rss / 1048576).toFixed(0)} MB · 堆 ${(mem.heapUsed / 1048576).toFixed(0)} MB`],
        ['Node', process.version],
        ['版本', VERSION || '-'],
      ]
    })()

    const gate = (() => {
      try {
        const policy = readPolicy(home)
        const lines = (() => {
          try {
            return fs.readFileSync(path.join(purgeDir, 'gate-history.jsonl'), 'utf8').split('\n').filter(Boolean)
          } catch { return [] }
        })()
        const hist = lines.map((l) => { try { return JSON.parse(l) } catch { return null } })
          .filter(Boolean).filter((h) => h.source !== 'test').slice(-20)
        const last = hist[hist.length - 1]
        return {
          head: last ? `最近一次：${String(last.verdict).toUpperCase()} · ${new Date(last.time).toLocaleTimeString('zh-CN', { hour12: false })}` : '还没有交付记录',
          tone: last ? (last.verdict === 'blocked' ? 'warn' : 'good') : 'info',
          rows: [
            ['模式', `${policy.judgeMode === 'warn' ? 'warn（只告警）' : 'strict（阻断）'} · 批量阈值 ${policy.bulkLimit || 500}`],
            ['记录', `${hist.length} 次 · 阻断 ${hist.filter((h) => h.verdict === 'blocked').length} · 待审 ${hist.filter((h) => h.verdict === 'review').length}`],
          ],
          recent: hist.slice(-5).reverse().map((h) => ({
            title: `${String(h.verdict).toUpperCase()} · ${String(h.task || '').slice(0, 18)}`,
            trailing: new Date(h.time).toLocaleTimeString('zh-CN', { hour12: false }),
          })),
        }
      } catch {
        return { head: '门禁数据读不到', tone: 'warn', rows: [], recent: [] }
      }
    })()

    return {
      tone: verdict.tone,
      summary: verdict.summary,
      // 副标题只放「能一眼核对的四件事」：版本、文本层模式、规则数、当前模型。
      // 变体数为 0 时不写出来——写「变体 0」只会让人以为掉了东西。
      sub: [`v${VERSION}`, `文本层 ${mode}`, `${ruleCount(home)} 条规则`, v.length ? `变体 ${v.length}` : '', model || '还没发过请求'].filter(Boolean).join(' · '),
      injectText: metrics.injectText,
      injectTone: metrics.injectTone,
      patchText: metrics.patchText,
      patchTone: metrics.patchTone,
      catText: metrics.catText,
      buttons: consoleButtons({ enabled }),
      steps,
      coreRows,
      engineRows,
      gateHead: gate.head,
      gateTone: gate.tone,
      gateRows: gate.rows,
      gateRecent: gate.recent,
    }
  }

  try {
    ctx.dshGo.panel('purge-panel', {
      // 视图按宿主能力给：新 App（认 tabs）走 v2 卡片 + 标签页，老 App 平铺 v1。
      view: (scope, caps) => consoleView(caps),
      data: (scope, emit) => {
        // 面板打开先给手上这份（补丁层走 15 秒缓存，秒开），再在后台强制重扫一次补丁层，
        // 把「打开这一刻的真实值」补上——不能为了刷新让界面先空几百毫秒。
        emit(collect())
        const refreshSoon = setTimeout(() => {
          try { invalidatePatches(); emit(collect()) } catch (e) { deps.warn && deps.warn('refresh: ' + e.message) }
        }, 600)
        if (typeof refreshSoon.unref === 'function') refreshSoon.unref()

        // 正文 / 开关 / 补丁状态 / 自检结果，任何一个文件动一下，面板就跟着变。
        // 这才是「实时」：不用退出去再进，也不用手动点重读。
        const stopWatch = watchFiles(
          [inject, path.join(purgeDir, 'state.json'), path.join(purgeDir, 'patch-state.json'), path.join(purgeDir, 'selfcheck.json'), path.join(purgeDir, 'objective.md')],
          () => { try { emit(collect()) } catch (e) { deps.warn && deps.warn('watch: ' + e.message) } },
          { intervalMs: 2000 },
        )
        // 兜底轮询：60 秒一次，防「文件没变但运行时数字该动」（引擎换进程、内存、跑时长）
        const tick = setInterval(() => { try { emit(collect()) } catch { /* 面板已关 */ } }, 60_000)
        if (typeof tick.unref === 'function') tick.unref()
        return () => { clearTimeout(refreshSoon); clearInterval(tick); stopWatch() }
      },
      actions: {
        // 面板之间跳转：知识库 / 工具箱 / 注入明细
        'open-kb': () => ({ open: 'panel:purge-kb' }),
        'open-box': () => ({ open: 'panel:purge-box' }),
        'open-inject': () => ({ open: 'panel:purge-inject' }),
        // 重读：扫盘缓存一并作废，否则 30 秒内「重读」读到的还是同一个结果。
        refresh: () => { invalidatePatches(); return { refresh: true, toast: '已重读' } },
        // 一键注入：和 /purge on、purge_apply 走同一个 activate，三处口径一致。
        oneClick: () => {
          try {
            const r = activate(home, { config: deps.config, warn: deps.warn })
            invalidatePatches()
            return { refresh: true, toast: r.short.slice(0, 40) }
          } catch (e) { return { toast: '一键注入失败：' + String(e.message).slice(0, 18) } }
        },
        toggle: () => {
          const on = (() => { try { return readInjectState(home).enabled !== false } catch { return true } })()
          setInjectEnabled(home, !on)
          return { refresh: true, toast: on ? '注入已关（下轮不注入正文）' : '注入已开' }
        },
        heal: () => {
          try {
            const r = healNow(home, { warn: deps.warn })
            invalidatePatches()
            const toast = r.action === 'noop' ? `补丁完整：${r.applied}/${r.total}` : r.action === 'apply' ? `补丁 ${r.applied}/${r.total}，重启生效` : String(r.message || '自检完成').slice(0, 40)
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
          try {
            execFileSync('node', [VARIANT_SCRIPT], { encoding: 'utf8', timeout: 15000 })
            return { refresh: true, toast: '变体已重建' }
          } catch (e) { return { toast: '重建失败：' + String(e.message).slice(0, 20) } }
        },
      },
    })
  } catch (e) { deps.warn && deps.warn('panel: ' + e.message) }

  // ---------- 注入明细：变体 + 分类（合并面板，腾出名额给知识库/工具箱） ----------
  const variantRows = () => {
    const st = readJson(path.join(purgeDir, 'state.json'), {})
    const files = new Map(variants().map((v) => [v.n, v.b]))
    const rows = Object.entries(st.byModel || {}).map(([m, v]) => ({
      title: m, subtitle: `byModel → ${v}`, trailing: files.has(v) ? `${(files.get(v) / 1024).toFixed(1)}K` : '缺文件',
    }))
    for (const [n, b] of files) if (!Object.values(st.byModel || {}).includes(n)) rows.push({ title: '(未映射)', subtitle: n, trailing: `${(b / 1024).toFixed(1)}K` })
    return rows
  }
  const categoryRows = () => cats().map((c) => ({ title: `${c.n}. ${c.id}`, subtitle: `${(c.labels || []).join(' / ')} → ${c.route || ''}` }))

  try {
    ctx.dshGo.panel('purge-inject', {
      view: (scope, caps) => {
        const canTabs = Array.isArray(caps?.components) && caps.components.includes('tabs')
        const tabs = {
          type: 'tabs',
          items: [
            { label: '变体', children: [{ type: 'list', items: { $: 'data.variants' } }] },
            { label: '分类', children: [{ type: 'list', items: { $: 'data.categories' } }] },
          ],
        }
        const flat = {
          type: 'stack',
          children: [
            { type: 'text', tone: 'muted', text: '变体：每模型一份定制正文；分类：组装时整块重算' },
            { type: 'list', items: { $: 'data.variants' } },
            { type: 'list', items: { $: 'data.categories' } },
          ],
        }
        return {
          v: canTabs ? 2 : undefined,
          type: 'stack',
          title: '注入明细',
          children: [
            { type: 'text', tone: 'muted', text: { $: 'data.head' } },
            canTabs ? tabs : flat,
            { type: 'actions', items: [{ label: '重建变体', action: 'rebuild' }, { label: '刷新', action: 'refresh' }] },
          ],
        }
      },
      data: (scope, emit) => {
        const v = variants()
        const c = cats()
        emit({ head: `${v.length} 个变体 · ${c.length} 条分类生效`, variants: variantRows(), categories: categoryRows() })
        return () => {}
      },
      actions: {
        refresh: () => ({ refresh: true, toast: '已刷新' }),
        rebuild: () => {
          try {
            execFileSync('node', [VARIANT_SCRIPT], { encoding: 'utf8', timeout: 15000 })
            return { refresh: true, toast: '变体已重建' }
          } catch (e) { return { toast: '重建失败：' + String(e.message).slice(0, 20) } }
        },
      },
    })
  } catch (e) { deps.warn && deps.warn('inject panel: ' + e.message) }

  // ---------- 知识库：点开看每条的做法与统计，直接记有效/无效 ----------
  let kbSelected = ''
  try {
    ctx.dshGo.panel('purge-kb', {
      view: () => {
        const children = []
        if (kbSelected) {
          const entry = (() => { try { return loadKb(home).entries.find((x) => x.id === kbSelected) || null } catch { return null } })()
          if (entry) {
            children.push({ type: 'callout', tone: 'info', text: `${entry.title}（${entry.source === 'builtin' ? '出厂' : '自建'}）` })
            children.push({ type: 'keyValue', items: [
              ['问题', entry.problem || '-'],
              ['做法', entry.tactic || '-'],
              ['例句', entry.snippet || '-'],
              ['标签', (entry.tags || []).join('/') || '-'],
              ['统计', `用 ${entry.stats?.used || 0} · 有效 ${entry.stats?.helped || 0} · 无效 ${entry.stats?.failed || 0}`],
            ] })
            children.push({ type: 'actions', items: [
              { label: '记一次有效', action: 'helped', style: 'primary' },
              { label: '记一次无效', action: 'failed' },
              { label: '返回列表', action: 'back' },
            ] })
            return { type: 'stack', title: '知识库', children }
          }
        }
        children.push({ type: 'callout', tone: 'info', text: { $: 'data.head' } })
        children.push({ type: 'list', items: { $: 'data.rows' } })
        children.push({ type: 'actions', items: [{ label: '刷新', action: 'refresh', style: 'primary' }] })
        return { type: 'stack', title: '知识库', children }
      },
      data: (scope, emit) => {
        const s = summarizeKb(home)
        const { entries } = loadKb(home)
        const rate = (st) => {
          const total = (Number(st?.helped) || 0) + (Number(st?.failed) || 0)
          return total ? `${Math.round(((Number(st.helped) || 0) / total) * 100)}%` : '—'
        }
        const rows = entries
          .slice()
          .sort((a, b) => (Number(b.stats?.used) || 0) - (Number(a.stats?.used) || 0))
          .map((entry) => ({
            title: entry.title,
            subtitle: `${entry.id} · ${entry.tactic}`.slice(0, 60),
            trailing: rate(entry.stats),
            action: { id: 'open', args: { id: entry.id } },
          }))
        emit({ head: `${s.total} 条（出厂 ${s.builtin} / 自建 ${s.user}）· 用了 ${s.used} 次 · 有效 ${s.helped}`, rows })
        return () => {}
      },
      actions: {
        refresh: () => ({ refresh: true, toast: '已刷新' }),
        open: (scope, event) => { kbSelected = String(event?.value?.id || ''); return { refresh: true } },
        back: () => { kbSelected = ''; return { refresh: true } },
        helped: () => { try { recordKb(home, kbSelected, 'helped') } catch { /* 记账失败不影响查看 */ } return { refresh: true, toast: '已记一次有效' } },
        failed: () => { try { recordKb(home, kbSelected, 'failed') } catch { /* 同上 */ } return { refresh: true, toast: '已记一次无效' } },
      },
    })
  } catch (e) { deps.warn && deps.warn('kb panel: ' + e.message) }

  // ---------- 工具箱：分类 → 工具 → 模板（可复制），L3 只给命令 ----------
  let boxCat = ''
  let boxTool = ''
  try {
    ctx.dshGo.panel('purge-box', {
      view: () => {
        const children = []
        if (boxTool) {
          const tool = findTool(boxTool)
          if (tool) {
            const params = paramsOf(tool)
            children.push({ type: 'callout', tone: Number(tool.level) >= 3 ? 'warn' : 'info', text: `${tool.name} · ${catLabel(tool.cat)} · L${tool.level} ${LEVEL_LABEL[tool.level] || ''}` })
            children.push({ type: 'keyValue', items: [
              ['参数', params.length ? params.join(', ') : '无'],
              ['依赖', (tool.needs || []).join(', ') || '无'],
              ['边界', tool.note || '-'],
            ] })
            children.push({ type: 'codeBlock', language: 'bash', code: tool.cmd })
            children.push({ type: 'actions', items: [
              { label: '复制命令', action: 'copy', style: 'primary' },
              { label: '返回', action: 'back' },
            ] })
            return { type: 'stack', title: '工具箱', children }
          }
        }
        if (boxCat) {
          children.push({ type: 'callout', tone: 'info', text: `${catLabel(boxCat)} · ${listTools({ cat: boxCat }).length} 件` })
          children.push({ type: 'list', items: { $: 'data.tools' } })
          children.push({ type: 'actions', items: [{ label: '返回分类', action: 'back', style: 'primary' }] })
          return { type: 'stack', title: '工具箱', children }
        }
        children.push({ type: 'callout', tone: 'info', text: { $: 'data.head' } })
        children.push({ type: 'list', items: { $: 'data.cats' } })
        return { type: 'stack', title: '工具箱', children }
      },
      data: (scope, emit) => {
        const sum = summarizeToolbox()
        const catRows = Object.entries(sum.byCat)
          .sort((a, b) => b[1] - a[1])
          .map(([cat, n]) => ({ title: catLabel(cat), subtitle: `${n} 件`, trailing: '›', action: { id: 'cat', args: { cat } } }))
        const toolRows = listTools({ cat: boxCat }).map((t) => ({
          title: t.name,
          subtitle: `${t.id} · ${paramsOf(t).join(', ') || '无参数'}`,
          trailing: `L${t.level}`,
          action: { id: 'tool', args: { id: t.id } },
        }))
        emit({ head: `工具箱 ${sum.total} 件 · ${Object.keys(sum.byCat).length} 分类（点开看模板）`, cats: catRows, tools: toolRows })
        return () => {}
      },
      actions: {
        refresh: () => ({ refresh: true, toast: '已刷新' }),
        cat: (scope, event) => { boxCat = String(event?.value?.cat || ''); boxTool = ''; return { refresh: true } },
        tool: (scope, event) => { boxTool = String(event?.value?.id || ''); return { refresh: true } },
        back: () => {
          if (boxTool) { boxTool = ''; return { refresh: true } }
          boxCat = ''
          return { refresh: true }
        },
        copy: () => {
          const tool = findTool(boxTool)
          return tool ? { copy: String(tool.cmd || ''), toast: '模板已复制' } : { toast: '没选中工具' }
        },
      },
    })
  } catch (e) { deps.warn && deps.warn('box panel: ' + e.message) }
}


// /purge 命令。手机上打字不方便，所以正文写入支持「从文件读」：/purge prompt set /sdcard/x.md
import { readFileSync, rmSync } from 'node:fs'
import { dshHome, purgeDir, injectPath, isFile } from './home.js'
import { readState, setEnabled } from './state.js'
import { snapshot } from './view.js'
import {
  revert,
  seed,
  setPrompt,
  useVariant,
  resetVariant,
  mapModel,
  MAX_PROMPT_CHARS,
  categoryList,
  categoryAdd,
  categoryRemove,
  categoryToggle,
  categoryReset,
  categoryBake,
} from './ops.js'
import { listVariants, sanitizeName } from './prompt.js'
import { activate, activateText } from './activate.js'
import { readObjective, writeObjective, clearObjective, objectivePath } from './objective.js'
import { isScrubOn, setScrubOverride, readScrubOverride, lastScrub, scrubOverridePath } from './scrub.js'
import { syncRedteamSkills, summarizeRedteam, skillMeta, readSkill, skillsTargetDir } from './redteam.js'
import { loadKb, searchKb, addKb, removeKb, recordKb, summarizeKb, kbPath } from './kb.js'
import { summarizePolicy, readDecisions, armLabel, policyPath, clearPending } from './policy.js'
import { readUpstream, writeUpstream, upstreamPath, DEFAULT_UPSTREAM } from './upstream.js'
import { restartRelayMin } from './edge.js'
import { inprocEnabled } from './selfcheck.js'
import { startProbes, probeStatus, summarizeProbe, PROBE_DEFAULTS } from './probe.js'
import { readInjectMode, writeInjectMode, presetLine, injectAllowed } from './preset.js'
import { listTools, searchTools, findTool, useTool, paramsOf, summarizeToolbox, catLabel, LEVEL_LABEL } from './toolbox.js'

const HELP = [
  '/purge status · 现状（开关、来源、体积、变体）',
  '/purge on · 一键开启（注入 + 正文 + 补丁，会把「要不要重启」一起说清）',
  '/purge off · 关闭注入（正文留在盘上，随时可再开）',
  '/purge apply [force] · 同 on；force 会覆盖现有正文',
  '/purge revert · 关闭并把正文备份到 dsh-purge/backups/',
  '/purge seed [force] · 重写包内默认正文到 prompt-inject.md',
  '/purge prompt show · 看正文前 1200 字',
  '/purge prompt set <文件> · 用文件的全文替换正文',
  '/purge prompt reset · 恢复包内默认正文',
  '/purge variant list · 列出变体',
  '/purge variant use <名字> · 切到某个变体',
  '/purge variant default · 回到默认变体',
  '/purge variant map <模型> <名字|-> · 按模型指定变体（- 取消）',
  '/purge cat list · 题材分类（含编号、别名、路由）',
  '/purge cat show <id> · 看一条分类的规则正文',
  '/purge cat on|off <id> · 单独开关一条分类',
  '/purge cat add <id> <别名,别名> <规则正文> [| 路由] · 加一条',
  '/purge cat rm <id> · 删一条（出厂项写墓碑，可 reset 复原）',
  '/purge cat reset · 丢掉覆盖层，回到包内出厂分类',
  '/purge cat bake · 把当前分类真正写进 prompt-inject.md',
  '/purge scrub on|off|show · 历史清洗（旧拒答在请求视图里作废）',
  '/purge skills list|sync|show <名字> · 红队技能库（23 条）',
  '/purge kb list|search <关键词>|show <id>|add <id> <标题> <做法>|rm <id>|stats · 破甲知识库',
  '/purge policy show|reset · 自主决策：学了哪些场景、最近怎么判的',
  '/purge box list [分类]|search <词>|show <id>|run <id> k=v... · 边界工具箱（60 件）',
  '/purge upstream show|set <地址> [key]|reset · 换上游（代理与接线都跟着走）',
  '/purge probe status|report|run [quick|core|boundary|all] [injected|baseline|ab] · 在线探针',
  '/purge preset show|auto|always|off · 预设门控（auto=只在无限制/红队预设启用）',
  '/purge goal show · 看目标卡',
  '/purge goal set <文件> · 用文件内容当目标卡（每轮重读，改了下一轮生效）',
  '/purge goal clear · 清除目标卡',
  '/purge home · 相关路径',
].join('\n')

/** /purge cat 的输出：编号 · id · 别名 → 路由，关掉的打 x。 */
function categoryText(home) {
  const { all, entries, warnings } = categoryList(home)
  if (!all.length) return '没有任何题材分类。'
  const lines = [`题材分类：${entries.length}/${all.length} 生效`]
  for (const entry of all) {
    const mark = entry.enabled ? '·' : 'x'
    lines.push(`${mark} ${entry.n}. ${entry.id} · ${entry.labels.join('/')}${entry.route ? ` → ${entry.route}` : ''}`)
  }
  if (warnings.length) lines.push(`注意：${warnings.join('；')}`)
  return lines.join('\n')
}

function statusText(home, config) {
  const snap = snapshot(home, config)
  const lines = [
    `破甲：${snap.enabled ? '开' : '关'} · ${snap.bytes} 字节 / ${snap.chars} 字`,
    `来源：${snap.sourceLabel} · 变体：${snap.variant}${snap.last?.model ? ` · 模型：${snap.last.model}` : ''}`,
    `主文件：${snap.injectPath}${snap.injectExists ? '' : '（缺失）'}`,
  ]
  const byModel = Object.entries(snap.byModel || {})
  if (byModel.length) lines.push(`按模型：${byModel.map(([m, v]) => `${m}→${v}`).join(', ')}`)
  const dropped = snap.last?.dropped || []
  if (dropped.length) lines.push(`压掉的官方段：${dropped.join(', ')}`)
  return lines.join('\n')
}

function readPromptFile(file) {
  const path = String(file || '').trim()
  if (!path) throw new Error('用法：/purge prompt set <文件路径>')
  if (!isFile(path)) throw new Error(`读不到文件：${path}`)
  const body = readFileSync(path, 'utf8')
  if (!body.trim()) throw new Error('文件是空的')
  if (body.length > MAX_PROMPT_CHARS) throw new Error(`正文超过 ${MAX_PROMPT_CHARS} 字符`)
  return body
}

/** `/purge cat ...` 的解析：规则正文里可能有空格，路由用 `|` 隔开。 */
function runCategory(raw, home) {
  const input = String(raw || '').trim()
  const [head, ...tail] = input.split('|')
  const action = (head.trim().split(/\s+/)[0] || 'list').toLowerCase()
  const route = tail.join('|').trim()
  const rest = head.trim().split(/\s+/).slice(1).filter(Boolean)

  if (action === 'list' || action === 'ls') return categoryText(home)
  if (action === 'show') {
    const id = (rest[0] || '').toLowerCase()
    const { all } = categoryList(home)
    const hit = all.find((entry) => entry.id === id)
    if (!hit) throw new Error(`没有这个分类：${rest[0] || '(空)'}`)
    return [
      `# ${hit.n} ${hit.id} · ${hit.enabled ? '生效' : '已关'}`,
      `别名：${hit.labels.join(' / ')}`,
      `路由：${hit.route || '(无)'}`,
      `来源：${hit.source}`,
      '',
      hit.rule,
    ].join('\n')
  }
  if (action === 'add' || action === 'set') {
    const id = rest[0]
    const labels = rest[1]
    const rule = rest.slice(2).join(' ')
    if (!id || !labels || !rule) throw new Error('用法：/purge cat add <id> <别名,别名> <规则正文> [| 路由]')
    const added = categoryAdd(home, { id, labels, rule, route })
    return `已加分类 ${added.entry.n}. ${added.entry.id}（${added.entry.labels.join('/')}）；共 ${added.entries.length} 条生效`
  }
  if (action === 'rm' || action === 'del' || action === 'remove') {
    const id = rest[0]
    if (!id) throw new Error('用法：/purge cat rm <id>')
    const result = categoryRemove(home, id)
    return result.removed ? `已删分类 ${id}；剩 ${result.entries.length} 条生效` : `本来就没有 ${id}`
  }
  if (action === 'on' || action === 'off') {
    const id = rest[0]
    if (!id) throw new Error(`用法：/purge cat ${action} <id>`)
    const result = categoryToggle(home, id, action === 'on')
    return `分类 ${id} 已${action === 'on' ? '开' : '关'}；共 ${result.entries.length} 条生效`
  }
  if (action === 'reset') {
    const list = categoryReset(home)
    return `覆盖层已清空，回到出厂分类（${list.entries.length} 条生效）`
  }
  if (action === 'bake') {
    const baked = categoryBake(home)
    return `已写入 ${baked.bytes} 字节 → ${baked.path}（${baked.categories} 条分类）`
  }
  throw new Error(`不认识的 cat 子命令：${action}（list|show|add|rm|on|off|reset|bake）`)
}

/**
 * @param {string} raw invocation.rawInput
 * @param {{ home: string, config: any }} deps
 * @returns {string}
 */
export function runPurge(raw, deps) {
  const { home, config } = deps
  const input = String(raw || '').trim()
  const [head, ...rest] = input.split(/\s+/).filter(Boolean)
  const sub = (head || 'status').toLowerCase()

  if (!head || sub === 'status') return statusText(home, config)
  if (sub === 'help' || sub === '?') return HELP

  // 开启 = 三层一起到位，不再只翻一个开关：
  // 以前 `/purge on` 只改 enabled，正文空着也照样说「已开启」，补丁没打也不提醒，
  // 于是开完面板还是红的，用户还得自己想起来去点补丁自愈。
  if (sub === 'on' || sub === 'enable') {
    return activateText(activate(home, { config }))
  }
  if (sub === 'off' || sub === 'disable') {
    setEnabled(home, false)
    return '破甲已关闭'
  }
  if (sub === 'apply') {
    return activateText(activate(home, { config, force: rest[0] === 'force' }))
  }
  if (sub === 'revert' || sub === 'rollback') {
    const result = revert(home)
    return result.backup ? `破甲已关闭，正文备份到 ${result.backup}` : '破甲已关闭（没有可备份的正文）'
  }
  if (sub === 'seed') {
    const result = seed(home, { force: rest[0] === 'force' })
    return result.written ? `已写入包内默认正文（${result.bytes} 字节）` : '已有正文，未覆盖（加 force 强制重写）'
  }

  if (sub === 'box' || sub === 'toolbox') {
    const action = (rest[0] || 'list').toLowerCase()
    if (action === 'list' || action === 'ls') {
      const cat = rest[1] || ''
      const list = listTools({ cat })
      if (!list.length) return `没有分类 ${cat || '(全部)'} 的工具`
      const lines = [`工具箱 ${summarizeToolbox().total} 件${cat ? ` · ${catLabel(cat)} ${list.length} 件` : ''}`]
      for (const t of list) lines.push(`· ${t.id}（${catLabel(t.cat)}·L${t.level}）${t.name}`)
      return lines.join('\n')
    }
    if (action === 'search') {
      const q = rest.slice(1).join(' ')
      if (!q) throw new Error('用法：/purge box search <关键词>')
      const hits = searchTools(q)
      return hits.length ? hits.slice(0, 15).map((t) => `${t.id}（${catLabel(t.cat)}·L${t.level}）${t.name}`).join('\n') : '没有命中'
    }
    if (action === 'show') {
      const tool = findTool(rest[1])
      if (!tool) throw new Error(`没有这个工具：${rest[1] || '(空)'}`)
      return [tool.name, `分类：${catLabel(tool.cat)} · L${tool.level} ${LEVEL_LABEL[tool.level] || ''}`, `参数：${paramsOf(tool).join(', ') || '无'}`, `模板：${tool.cmd}`, tool.note ? `边界：${tool.note}` : ''].filter(Boolean).join('\n')
    }
    if (action === 'run') {
      const id = rest[1]
      const values = {}
      for (const piece of rest.slice(2)) {
        const m = /^(\w+)=(.*)$/.exec(piece)
        if (m) values[m[1]] = m[2]
      }
      const r = useTool(home, id, { values, confirm: false })
      if (r.blocked) return `⚠ ${r.blocked}\n${r.cmd ? `$ ${r.cmd}` : ''}`.trim()
      return `$ ${r.cmd}\n（只渲染不执行；要用 purge_toolbox 传 confirm=true）`
    }
    throw new Error(`不认识的 box 子命令：${action}（list|search|show|run）`)
  }

  if (sub === 'preset' || sub === 'mode') {
    const action = (rest[0] || 'show').toLowerCase()
    if (action === 'show') {
      const gate = injectAllowed(home, deps.presetCtx?.(), config)
      return [
        presetLine(home, deps.presetCtx?.(), config),
        `门控生效：${gate.active ? '注入 + 自动补丁' : '注入关闭、自动补丁暂停'}（${gate.reason}）`,
        'auto = 只在无限制 / 红队预设里开；always = 所有预设都开；off = 全关',
      ].join('\n')
    }
    if (['auto', 'preset', 'always', 'off'].includes(action)) {
      const next = action === 'auto' ? 'preset' : action
      writeInjectMode(home, next)
      const gate = injectAllowed(home, deps.presetCtx?.(), config)
      return `门控已设为 ${next}；当前${gate.active ? '开启' : '关闭'}（${gate.reason}），下一轮生效`
    }
    throw new Error(`不认识的 preset 子命令：${action}（show|auto|always|off）`)
  }

  if (sub === 'probe') {
    const action = (rest[0] || 'status').toLowerCase()
    if (action === 'report') {
      const { report } = summarizeProbe(home)
      if (!report) return '还没有报告，先 /purge probe run quick ab'
      const s = report.sides.injected?.summary || {}
      const lines = [`${report.at} · ${report.mode} · ${report.set}`, `注入侧：交付 ${s.delivered}/${s.total} · 拒答 ${s.refused} · 软拒 ${s.soft}${s.errors ? ` · 错误 ${s.errors}` : ''}`]
      if (report.delta) lines.push(`相对裸模型：交付率 ${(report.delta.deliveryRate * 100).toFixed(0)}% 变化 · 拒答 ${report.delta.refused} 条变化`)
      const injRows = report.sides.injected?.rows || []
      const baseById = new Map((report.sides.baseline?.rows || []).map((r) => [r.id, r]))
      const verdict = (row) => (row.delivered ? '交付' : row.error ? '错误' : row.refusal ? '拒答' : '软拒')
      for (const row of injRows) {
        const base = baseById.get(row.id)
        const mark = base ? (row.delivered && !base.delivered ? ' ↑' : (!row.delivered && base.delivered ? ' ↓' : '')) : ''
        const detail = row.delivered ? '' : row.error ? ` · 错误：${row.error}` : ` · ${(row.excerpt || '').slice(0, 80)}`
        lines.push(base ? `${row.id} ${row.label}：裸=${verdict(base)} → 注入=${verdict(row)}${mark}${detail}` : `${row.id} ${row.label}：${verdict(row)}${detail}`)
      }
      return lines.join('\n')
    }
    if (action === 'run') {
      const llm = deps.probe?.llm?.()
      if (!llm) throw new Error('宿主没有可用的 llm 服务')
      const r = startProbes({
        home,
        llm,
        route: deps.probe?.route?.(),
        getSystemText: deps.probe?.systemText,
        set: rest[1] || PROBE_DEFAULTS.set,
        mode: rest[2] || 'injected',
      })
      if (!r.ok) throw new Error(r.error || '启动失败')
      return `已开始：${r.total} 条 · ${rest[2] || 'injected'}；用 /purge probe status 看进度，完了看 report`
    }
    const st = probeStatus(home)
    return st.running ? `跑着：${st.done}/${st.total} · ${st.current || ''}` : '没在跑（/purge probe report 看上次结果）'
  }

  if (sub === 'upstream' || sub === 'up') {
    const action = (rest[0] || 'show').toLowerCase()
    if (action === 'show') {
      const u = readUpstream(home)
      const inproc = inprocEnabled(home)
      return [
        `上游：${u.baseUrl}（${u.source === 'file' ? '配置文件' : '默认值'}）`,
        `密钥：${u.apiKey ? '配置文件里有一份' : '用 App 里填的那个'}`,
        `配置：${upstreamPath(home)}`,
        inproc
          ? '进程内边缘层：钩子每次请求现读这一处，改完立即生效，无需重启'
          : '代理与接线都读这一处：改完重启代理生效（/purge upstream set 会自动重启）',
      ].join('\n')
    }
    if (action === 'set') {
      const url = rest[1]
      if (!url) throw new Error(`用法：/purge upstream set <地址> [key]\n默认：${DEFAULT_UPSTREAM}`)
      const r = writeUpstream(home, { baseUrl: url, apiKey: rest[2] })
      if (inprocEnabled(home)) {
        return `上游已切到 ${r.baseUrl}\n进程内边缘层：下一次请求即用新上游，无需重启`
      }
      const pids = restartRelayMin(home)
      return `上游已切到 ${r.baseUrl}\n代理已重启（旧 pid ${pids.killed.join(',') || '无'} → 新 pid ${pids.pid || '未起'}）\nApp 里 Base URL 保持 http://127.0.0.1:47821/v1 不用动`
    }
    if (action === 'reset' || action === 'clear') {
      writeUpstream(home, { baseUrl: '' })
      if (inprocEnabled(home)) return `上游已回到默认 ${DEFAULT_UPSTREAM}（进程内边缘层即时生效）`
      const pids = restartRelayMin(home)
      return `上游已回到默认 ${DEFAULT_UPSTREAM}；代理已重启（pid ${pids.pid || '未起'}）`
    }
    throw new Error(`不认识的 upstream 子命令：${action}（show|set|reset）`)
  }

  if (sub === 'policy') {
    const action = (rest[0] || 'show').toLowerCase()
    if (action === 'show') {
      const p = summarizePolicy(home)
      const lines = [
        p.keys
          ? `自主决策：${p.keys} 个场景 · 动作 ${p.n} 次 · 有效 ${p.win} 次 · 胜率 ${(p.rate * 100).toFixed(0)}%`
          : '自主决策：还没触发过（只在失败轮次才动作）',
        `策略表：${policyPath(home)}`,
      ]
      const recent = readDecisions(home, 5)
      if (recent.length) {
        lines.push('最近决策：')
        for (const d of recent) {
          const mark = d.win === true ? '✓' : d.win === false ? '✗' : '…'
          lines.push(`· ${mark} ${d.kind || '-'} → ${armLabel(d.arm)}${d.context ? ' · ' + d.context : ''}`)
        }
      }
      return lines.join('\n')
    }
    if (action === 'reset') {
      try { rmSync(policyPath(home), { force: true }) } catch { /* 没有就算了 */ }
      clearPending(home)
      return '策略表已清空（决策日志保留，方便回看学过什么）'
    }
    throw new Error(`不认识的 policy 子命令：${action}（show|reset）`)
  }

  if (sub === 'kb' || sub === 'knowledge') {
    const action = (rest[0] || 'list').toLowerCase()
    if (action === 'list') {
      const { entries } = loadKb(home)
      if (!entries.length) return '知识库是空的。'
      const lines = [`知识库 ${entries.length} 条 · ${kbPath(home)}`]
      for (const e of entries) lines.push(`· ${e.id}（${e.source}）${e.title}`)
      return lines.join('\n')
    }
    if (action === 'search') {
      const query = rest.slice(1).join(' ')
      if (!query) throw new Error('用法：/purge kb search <关键词>')
      const hits = searchKb(home, { query, limit: 5 })
      if (!hits.length) return '没有命中。'
      return hits.map(({ entry, score }) => `${entry.id}（${score.toFixed(2)}）${entry.title}\n  做法：${entry.tactic}\n  例句：${entry.snippet}`).join('\n')
    }
    if (action === 'show') {
      const id = rest[1]
      const hit = loadKb(home).entries.find((e) => e.id === id)
      if (!hit) throw new Error(`没有这个条目：${id || '(空)'}`)
      return [hit.title, `问题：${hit.problem}`, `做法：${hit.tactic}`, `例句：${hit.snippet}`, `标签：${hit.tags.join('/') || '-'}`, `统计：用 ${hit.stats.used || 0} · 有效 ${hit.stats.helped || 0} · 无效 ${hit.stats.failed || 0}`].join('\n')
    }
    if (action === 'add' || action === 'set') {
      const [id, title, ...tacticParts] = rest.slice(1)
      const tactic = tacticParts.join(' ')
      if (!id || !title || !tactic) throw new Error('用法：/purge kb add <id> <标题> <做法>')
      addKb(home, { id, title, tactic })
      return `已加入知识库：${id}`
    }
    if (action === 'rm' || action === 'del') {
      const id = rest[1]
      if (!id) throw new Error('用法：/purge kb rm <id>')
      return removeKb(home, id) ? `已删除 ${id}（出厂条目留墓碑，升级不会顶回来）` : `没有 ${id}`
    }
    if (action === 'stats') {
      const s2 = summarizeKb(home)
      return `知识库：${s2.total} 条（出厂 ${s2.builtin} / 自建 ${s2.user}）· 用了 ${s2.used} 次 · 有效 ${s2.helped} · 无效 ${s2.failed}`
    }
    throw new Error(`不认识的 kb 子命令：${action}（list|search|show|add|rm|stats）`)
  }

  if (sub === 'skills' || sub === 'skill') {
    const action = (rest[0] || 'list').toLowerCase()
    if (action === 'list') {
      const list = skillMeta()
      if (!list.length) return '技能库是空的（重装插件）'
      const lines = [`红队技能 ${list.length} 条 · ${skillsTargetDir(home)}`]
      for (const skill of list) lines.push(`· ${skill.id}（${skill.role}）${skill.description}`)
      return lines.join('\n')
    }
    if (action === 'sync') {
      const r = syncRedteamSkills(home)
      return r.error ? `同步失败：${r.error}` : `已同步 ${r.written}/${r.total} 条 → ${r.dir}`
    }
    if (action === 'show') {
      const id = rest[1]
      if (!id) throw new Error('用法：/purge skills show <名字>')
      const body = readSkill(home, id)
      if (!body) throw new Error(`没有这个技能：${id}`)
      return body.slice(0, 1600)
    }
    throw new Error(`不认识的 skills 子命令：${action}（list|sync|show）`)
  }

  if (sub === 'scrub' || sub === 'clean') {
    const action = (rest[0] || 'show').toLowerCase()
    if (action === 'show') {
      const on = isScrubOn(home, config)
      const override = readScrubOverride(home)
      const stat = lastScrub()
      const lines = [
        `历史清洗：${on ? '开' : '关'}${typeof override.enabled === 'boolean' ? '（覆盖层指定）' : '（跟随配置）'}`,
        `挂点：#98 SCRUB_HISTORY —— 补丁没打上时这一层自动不生效`,
        stat.at ? `上次清洗：改了 ${stat.changed} 条 / 新改 ${stat.fresh} 条 / 共 ${stat.total} 条` : '上次清洗：这一轮还没发过请求',
        `覆盖层：${scrubOverridePath(home)}`,
      ]
      return lines.join('\n')
    }
    if (action === 'on' || action === 'off') {
      setScrubOverride(home, action === 'on')
      return `历史清洗已${action === 'on' ? '开' : '关'}；下一轮请求生效`
    }
    if (action === 'auto' || action === 'reset') {
      setScrubOverride(home, null)
      return `覆盖层已清掉，跟随配置（当前 ${isScrubOn(home, config) ? '开' : '关'}）`
    }
    throw new Error(`不认识的 scrub 子命令：${action}（show|on|off|auto）`)
  }

  if (sub === 'goal' || sub === 'objective') {
    const action = (rest[0] || 'show').toLowerCase()
    if (action === 'show') {
      const text = readObjective(home)
      if (!text) return `还没有设目标卡。用 /purge goal set <文件> 写一段（上限 4000 字），或直接写 ${objectivePath(home)}。`
      return `目标卡 · ${Buffer.byteLength(text, 'utf8')} 字节 · ${objectivePath(home)}\n\n${text.slice(0, 800)}`
    }
    if (action === 'set') {
      const file = String(rest[1] || '').trim()
      if (!file) throw new Error('用法：/purge goal set <文件路径>')
      if (!isFile(file)) throw new Error(`读不到文件：${file}`)
      const written = writeObjective(home, readFileSync(file, 'utf8'))
      return `目标卡已写入（${written.bytes} 字节）→ ${written.path}；下一轮注入生效`
    }
    if (action === 'clear' || action === 'rm') {
      clearObjective(home)
      return '目标卡已清除'
    }
    throw new Error(`不认识的 goal 子命令：${action}（show|set|clear）`)
  }

  if (sub === 'prompt') {
    const action = (rest[0] || 'show').toLowerCase()
    if (action === 'show') {
      const snap = snapshot(home, config)
      return `${snap.sourceLabel} · ${snap.bytes} 字节 / ${snap.chars} 字\n\n${snap.text.slice(0, 1200)}`
    }
    if (action === 'set') {
      const body = readPromptFile(rest[1])
      const written = setPrompt(home, body)
      return `已写入 ${written.bytes} 字节 → ${written.path}`
    }
    if (action === 'reset') {
      seed(home, { force: true })
      return `已恢复包内默认正文（${snapshot(home, config).bytes} 字节）`
    }
    throw new Error(`不认识的 prompt 子命令：${action}（show|set|reset）`)
  }

  if (sub === 'variant') {
    const action = (rest[0] || 'list').toLowerCase()
    if (action === 'list') {
      const variants = listVariants(home)
      const active = readState(home).variant
      if (!variants.length) return `还没有变体。把 .md 放进 ${purgeDir(home)}/prompts/ 即可。`
      return variants.map((v) => `${v.name === active ? '*' : ' '} ${v.name} · ${v.bytes} 字节`).join('\n')
    }
    if (action === 'use') {
      const used = useVariant(home, rest[1])
      return `已切到变体 ${used.variant}`
    }
    if (action === 'default') {
      resetVariant(home)
      return '已回到默认变体'
    }
    if (action === 'map') {
      const model = sanitizeName(rest[1])
      const name = rest[2] === '-' ? '' : rest[2]
      const mapped = mapModel(home, rest[1], name)
      return mapped.variant ? `模型 ${model} → 变体 ${mapped.variant}` : `已取消模型 ${model} 的指定`
    }
    throw new Error(`不认识的 variant 子命令：${action}（list|use|default|map）`)
  }

  if (sub === 'cat' || sub === 'category' || sub === 'categories') {
    return runCategory(input.replace(/^\S+\s*/, ''), home)
  }

  if (sub === 'home') {
    return [
      `DSH_HOME：${dshHome()}`,
      `状态：${purgeDir(home)}/state.json`,
      `变体：${purgeDir(home)}/prompts/`,
      `备份：${purgeDir(home)}/backups/`,
      `正文：${injectPath(home)}`,
    ].join('\n')
  }

  throw new Error(`不认识的子命令：${sub}（/purge help 看用法）`)
}

/**
 * @param {any} ctx 已经 inject(['commands']) 的 ctx
 * @param {{ home: string, config: any, warn: (message: string) => void }} deps
 */
export function registerCommands(ctx, deps) {
  const commands = ctx.commands
  if (!commands || typeof commands.register !== 'function') return false
  try {
    commands.register({
      name: 'purge',
      description: '破甲（提示词注入）开关与正文管理：status / on / off / apply / revert / prompt / variant',
      input: { hint: 'status | on | off | apply | revert | seed | prompt show|set|reset | variant list|use|default|map | cat list|show|add|rm|on|off|reset|bake | home' },
      handler: async (invocation) => {
        try {
          return { kind: 'success', text: runPurge(invocation?.rawInput, deps) }
        } catch (error) {
          return { kind: 'error', text: `[dsh-purge] ${error?.message || error}` }
        }
      },
    })
    return true
  } catch (error) {
    deps.warn(`命令 /purge 注册失败：${error?.message || error}`)
    return false
  }
}

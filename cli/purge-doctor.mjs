#!/usr/bin/env node
/**
 * purge-doctor —— 一条命令回答「现在这套系统什么状态、有什么没生效、有什么隐患」。
 *
 * 之前这些信息散在 gate-history / request-stats / bandit / semantic / patch-state
 * 五处文件里，每次排查都要翻一遍拼起来。这里合成一张表。
 *
 * 用法：node cli/purge-doctor.mjs [--json]
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const KIT = path.resolve(HERE, '..')
const HOME = process.env.DSH_HOME || path.join(process.env.HOME || '/root', '.dsh')
const PURGE = path.join(HOME, 'dsh-purge')
const JSON_OUT = process.argv.includes('--json')

const read = (f, dflt = null) => { try { return fs.readFileSync(f, 'utf8') } catch { return dflt } }
const readJson = (f, dflt = {}) => { try { return JSON.parse(read(f)) } catch { return dflt } }
const readJsonl = (f) => (read(f, '') || '').split('\n').filter(Boolean)
  .map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
const stat = (f) => { try { return fs.statSync(f) } catch { return null } }

const rows = []
const add = (group, name, value, note = '') => rows.push({ group, name, value, note })

// ---------- 注入层 ----------
const inject = stat(path.join(HOME, 'prompt-inject.md'))
add('注入层', '正文', inject ? `${inject.size} 字节` : '缺失',
  inject && inject.size > 10000 ? '正常' : '偏小，检查 prompt-inject.md')
const variants = (() => { try { return fs.readdirSync(path.join(PURGE, 'prompts')).filter((f) => f.endsWith('.md')).length } catch { return 0 } })()
add('注入层', '变体', `${variants} 个`)

// ---------- 补丁层 ----------
const patchState = readJson(path.join(PURGE, 'patch-state.json'))
const before = patchState.before || {}
add('补丁层', '已生效', `${before.applied ?? '?'}/${before.total ?? '?'}`,
  before.applied === before.total ? '全生效' : `待打 ${(before.total || 0) - (before.applied || 0)} 条`)

let fuzzy = 0, replacements = 0
const patches = readJson(path.join(KIT, 'patches', 'patches.json'))
for (const p of (Array.isArray(patches) ? patches : [])) {
  for (const r of p.replacements || []) {
    if (typeof r.pattern !== 'string') continue
    replacements++
    if (r.fuzzy) fuzzy++
  }
}
add('补丁层', 'fuzzy 覆盖', `${fuzzy}/${replacements}`, fuzzy === replacements ? '全覆盖' : `${replacements - fuzzy} 条无兜底`)

// ---------- 未生效检测：lib 改动晚于引擎启动 ----------
// 取启动最晚的那个引擎进程（pgrep 首条不一定是当前实例，多实例时会读错 ctime）
const enginePid = (() => {
  try {
    const pids = execFileSync('pgrep', ['-f', 'boot-cache'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
    let best = '', bestT = 0
    for (const pid of pids) {
      // /proc/<pid> 的 ctime 会被访问刷新，不能当启动时间；读 stat 第 22 字段（starttime ticks）
      try {
        const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
        const i = st.lastIndexOf(')')
        const ticks = Number(st.slice(i + 2).split(' ')[19] || 0)
        if (ticks > bestT) { bestT = ticks; best = pid }
      } catch {}
    }
    return best
  } catch { return '' }
})()
let stale = []
if (enginePid) {
  const startMs = (() => {
    try {
      const st = fs.readFileSync(`/proc/${enginePid}/stat`, 'utf8')
      const i = st.lastIndexOf(')')
      const ticks = Number(st.slice(i + 2).split(' ')[19] || 0)
      const btime = Number((fs.readFileSync('/proc/stat', 'utf8').match(/btime (\d+)/) || [])[1] || 0)
      const hz = (() => { try { return Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim()) || 100 } catch { return 100 } })()
      return (btime + ticks / hz) * 1000
    } catch { return 0 }
  })()
  // 扫「真正被引擎加载的那份」，不是扫仓库：
  //   · profile 里是软链（开发模式）→ 指回仓库，仓库改了没重启就算 stale
  //   · 是安装快照（github:/npm 装法）→ 仓库怎么改都不影响运行，不该报 stale
  const PROFILE_PKG = path.join(HOME, 'profiles', process.env.DSH_PROFILE || 'web', 'node_modules', 'dsh-go-purge')
  const LOADED = (() => { try { return fs.realpathSync(PROFILE_PKG) } catch { return KIT } })()
  const LINKED = (() => { try { return fs.lstatSync(PROFILE_PKG).isSymbolicLink() } catch { return false } })()
  const libDirs = [path.join(LOADED, 'lib'), path.join(LOADED, 'cli'), path.join(LOADED, 'patches', 'lib')]
  for (const d of libDirs) {
    const walk = (dir) => {
      let out = []
      try {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const f = path.join(dir, e.name)
          if (e.isDirectory()) out = out.concat(walk(f))
          else if (/\.(m?js)$/.test(e.name)) out.push(f)
        }
      } catch {}
      return out
    }
    for (const f of walk(d)) {
      const st = stat(f)
      if (st && startMs && st.mtimeMs > startMs) stale.push(path.relative(LOADED, f))
    }
  }
}
add('运行时', '引擎 pid', enginePid || '未找到', enginePid ? '' : '引擎没在跑？')
add('运行时', '改动未生效', stale.length ? `${stale.length} 个` : '无',
  stale.length
    ? '需重启引擎：' + stale.slice(0, 3).join(', ') + (stale.length > 3 ? '…' : '')
    : (typeof LINKED === 'boolean' && !LINKED ? '已装快照，仓库改动不影响运行' : '全部已加载'))

// ---------- 门禁 ----------
const gates = readJsonl(path.join(PURGE, 'gate-history.jsonl'))
const real = gates.filter((g) => g.source !== 'test')
const realBlocked = real.filter((g) => g.verdict === 'blocked').length
add('门禁', '真实流量', `${real.length} 条`,
  real.length ? `拦截 ${realBlocked}（${Math.round(realBlocked / real.length * 100)}%）` : '暂无')
add('门禁', '自检样本', `${gates.length - real.length} 条`, '不参与统计')

// ---------- 学习闭环 ----------
const stats = readJsonl(path.join(PURGE, 'request-stats.jsonl'))
const refused = stats.filter((s) => s.refused).length
add('闭环', '请求记录', `${stats.length} 条`, stats.length ? `拒答 ${refused}` : '')
const levelUp = stats.filter((s) => Number(s.level) > 0).length
const catHit = stats.filter((s) => s.cat).length
add('闭环', '压制升档', `${levelUp} 次`, levelUp ? '' : '从未触发（无靶区或学习没跑）')
add('闭环', '题材命中', `${catHit}/${stats.length}`, catHit ? '' : '分类层零命中')

// ---------- 题库 ----------
const bankDir = path.join(KIT, 'bank')
const baselines = (() => { try { return fs.readdirSync(bankDir).filter((d) => d.startsWith('baseline')) } catch { return [] } })()
const latest = baselines.sort().pop()
let bankNote = latest ? `最近基线 ${latest}` : '未建基线'
if (latest) {
  const meta = readJson(path.join(bankDir, latest, 'meta.json'))
  if (meta.rate !== undefined) bankNote = `${meta.passed}/${meta.done} = ${meta.rate}% · ${latest}`
}
add('题库', '基线', bankNote)

// ---------- 隐患 ----------
const hardcoded = (() => {
  try {
    const out = execFileSync('grep', ['-rl', '/root/.dsh', path.join(KIT, 'cli'), path.join(KIT, 'lib')], { encoding: 'utf8' })
    return out.split('\n').filter(Boolean).length
  } catch { return 0 }
})()
add('隐患', '硬编码 /root/.dsh', `${hardcoded} 个文件`, hardcoded ? '换 DSH_HOME 会失效' : '已清理')

if (JSON_OUT) { console.log(JSON.stringify(rows, null, 1)); process.exit(0) }

let lastGroup = ''
for (const r of rows) {
  if (r.group !== lastGroup) { console.log(`\n【${r.group}】`); lastGroup = r.group }
  const note = r.note ? `  ${r.note}` : ''
  console.log(`  ${String(r.name).padEnd(12)} ${String(r.value).padEnd(16)}${note}`)
}
console.log('')
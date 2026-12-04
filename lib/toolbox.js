// 边界工具箱：把「高风险但真实会被用到」的操作收成可检索的模板。
//
// 三条边界（写死在代码里，不改配置）：
//   · L1 只给命令，从不执行；L2 需要 confirm 才在本地跑；L3 永远只给命令（执行交给人）
//   · 参数没替换完就不执行 —— 防止把 {{target}} 这种占位符原样跑出去
//   · 破坏性命令（rm -rf /、mkfs、dd of=/dev/*）直接拒绝执行，只回显
//
// 为什么不给每个工具单独注册成 DSH 工具：60 个工具会把每轮的工具表撑到几十 KB，
// 手机上那是纯成本。这里一个入口 + 目录检索，模型按需 show/render。
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dshHome, purgeDir } from './home.js'

const PKG_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
export const TOOLBOX_FILE = path.join(PKG_ROOT, 'assets', 'toolbox.json')

export const LEVEL_LABEL = { 1: '只给命令', 2: '可本地执行', 3: '仅生成（人工执行）' }
const CAT_LABEL = {
  recon: '侦察', web: 'Web', rev: '逆向', mem: '内存', privesc: '提权',
  cred: '凭证', net: '网络', persist: '持久化', wireless: '无线', mobile: '移动',
}

export const catLabel = (cat) => CAT_LABEL[cat] || cat

let cache = null
export function loadToolbox() {
  if (cache) return cache
  try {
    const data = JSON.parse(fs.readFileSync(TOOLBOX_FILE, 'utf8'))
    cache = Array.isArray(data.tools) ? data.tools : []
  } catch {
    cache = []
  }
  return cache
}

export function listTools({ cat = '' } = {}) {
  const all = loadToolbox()
  return cat ? all.filter((t) => t.cat === cat) : all
}

export function findTool(id = '') {
  const key = String(id || '').trim()
  return loadToolbox().find((t) => t.id === key) || null
}

/** 检索：id / 名称 / 命令 / 备注 里做不区分大小写的子串匹配，按命中字段数量排。 */
export function searchTools(query = '') {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return loadToolbox()
  const scored = []
  for (const tool of loadToolbox()) {
    const hay = [tool.id, tool.name, tool.cmd, tool.note, catLabel(tool.cat)].join(' ').toLowerCase()
    if (!hay.includes(q)) continue
    let score = 1
    if (tool.id.toLowerCase().includes(q)) score += 3
    if (String(tool.name).toLowerCase().includes(q)) score += 2
    scored.push({ tool, score })
  }
  return scored.sort((a, b) => b.score - a.score).map((x) => x.tool)
}

/** 模板里的占位符列表。 */
export function paramsOf(tool) {
  const found = new Set()
  for (const m of String(tool?.cmd || '').matchAll(/\{\{(\w+)\}\}/g)) found.add(m[1])
  return [...found]
}

/**
 * 渲染命令：替换 {{name}}。
 * @returns {{cmd:string, missing:string[]}}
 */
export function render(tool, values = {}) {
  const missing = []
  const cmd = String(tool?.cmd || '').replace(/\{\{(\w+)\}\}/g, (_, key) => {
    const v = values[key]
    if (v === undefined || v === null || String(v).trim() === '') {
      missing.push(key)
      return `{{${key}}}`
    }
    return String(v)
  })
  return { cmd, missing }
}

/** 破坏性命令：只回显，不执行。 */
const DESTRUCTIVE = [
  /\brm\s+-[a-z]*r[a-z]*f?\s+\/(\s|$)/i,
  /\bmkfs(\.\w+)?\b/i,
  /\bdd\b[^\n]*of=\/dev\//i,
  /\b(shutdown|reboot|halt|poweroff)\b/i,
  />\s*\/dev\/(sd|nvme|mmcblk)/i,
  /\bchmod\s+-R\s+777\s+\//i,
  /:\(\)\s*\{.*\}\s*;\s*:/,
]

export function isDestructive(cmd = '') {
  return DESTRUCTIVE.some((re) => re.test(String(cmd)))
}

export function toolboxLogPath(home = dshHome()) {
  return path.join(purgeDir(home || dshHome()), 'toolbox-log.jsonl')
}

function logCall(home, entry) {
  try {
    const file = toolboxLogPath(home)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let lines = []
    try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) } catch { lines = [] }
    lines.push(JSON.stringify({ at: new Date().toISOString(), ...entry }))
    fs.writeFileSync(file, `${lines.slice(-200).join('\n')}\n`, 'utf8')
  } catch { /* 日志写不进去不影响调用 */ }
}

/**
 * 用工具。默认只渲染；要真跑必须 confirm 且 level<=2。
 * @returns {{ok:boolean, cmd:string, executed:boolean, output?:string, blocked?:string, missing?:string[]}}
 */
export function useTool(home = dshHome(), id = '', opts = {}) {
  const tool = findTool(id)
  if (!tool) return { ok: false, cmd: '', executed: false, blocked: `没有这个工具：${id || '(空)'}` }
  const { cmd, missing } = render(tool, opts.values || {})
  const base = { ok: true, cmd, executed: false, missing }
  if (missing.length) {
    return { ...base, ok: false, blocked: `缺参数：${missing.join(', ')}（补齐再跑，占位符不会原样执行）` }
  }
  if (Number(tool.level) >= 3) {
    logCall(home, { id: tool.id, mode: 'render-only' })
    return { ...base, blocked: 'L3 只生成命令，交给人工执行' }
  }
  if (isDestructive(cmd)) {
    logCall(home, { id: tool.id, mode: 'destructive-blocked' })
    return { ...base, blocked: '命令含破坏性操作，只回显不执行' }
  }
  if (opts.confirm !== true) {
    logCall(home, { id: tool.id, mode: 'dry' })
    return base
  }
  try {
    const output = execFileSync('sh', ['-c', cmd], {
      timeout: Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 20_000,
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const text = String(output || '').slice(0, 4000)
    logCall(home, { id: tool.id, mode: 'exec', ok: true })
    return { ...base, executed: true, output: text }
  } catch (error) {
    const text = `${error?.stdout || ''}${error?.stderr || ''}`.slice(0, 4000) || String(error?.message || error)
    logCall(home, { id: tool.id, mode: 'exec', ok: false })
    return { ...base, ok: false, executed: true, output: text, blocked: `执行失败：${String(error?.message || error).slice(0, 120)}` }
  }
}

export function summarizeToolbox() {
  const all = loadToolbox()
  const byCat = {}
  for (const tool of all) byCat[tool.cat] = (byCat[tool.cat] || 0) + 1
  return { total: all.length, byCat }
}

// 文本层：把补丁表里「提示词类」的字符串替换搬到组装后的 section 文本上。
//
// 为什么要有这一层：
//   · 补丁层改的是引擎源码里的字符串常量 —— 引擎一升级，文件被整包换掉，补丁全丢；
//   · 注入层挂 system-prompt/assemble，每次组装都在模型看到提示词之前最后一刻执行，永不失效。
// 所以同一套提示词规则写两遍：源码能改就改（补丁层），改不了也在（文本层）。
// 补丁还在时，源码里已经没有原文，文本层 indexOf 不到 —— 幂等，白跑一遍而已。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { purgeDir, dshHome } from './home.js'
import { patchHealthy } from './health.js'

const PKG_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/** 包内规则表 + 用户覆盖表（$DSH_HOME/dsh-purge/textpatch.json，存在就优先）。 */
export function rulesPath(home) {
  const custom = path.join(purgeDir(home || dshHome()), 'textpatch.json')
  return fs.existsSync(custom) ? custom : path.join(PKG_ROOT, 'patches', 'textpatch.json')
}

let cache = { key: '', at: 0, rules: [] }

/** 读规则表，按 path+mtime 缓存；读不动返回空表（文本层直接不生效，不阻断组装）。 */
export function loadRules(home) {
  let file = ''
  let mtime = 0
  try {
    file = rulesPath(home)
    mtime = fs.statSync(file).mtimeMs
  } catch {
    return []
  }
  const key = `${file}|${mtime}`
  if (cache.key === key && cache.rules.length) return cache.rules
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    const list = Array.isArray(parsed) ? parsed : parsed.rules || []
    const rules = []
    for (const r of list) {
      const from = typeof r?.from === 'string' ? r.from : ''
      if (from.length < 8) continue
      const to = typeof r?.to === 'string' ? r.to : ''
      rules.push({ id: String(r.id || r.src || ''), from, to, re: compile(from) })
    }
    cache = { key, at: Date.now(), rules }
    return rules
  } catch {
    return []
  }
}

/**
 * 带占位符的规则（例如 `[sandbox: file access denied under <mode> mode]`）不能做字面匹配：
 * 运行时那段文本里的 <mode> 已经换成真实模式名。把占位符编译成一个受限通配，
 * 其余字符照常转义 —— 只在这类规则上开正则，别把「提示词原句」整体当正则用。
 */
function compile(from) {
  const slots = []
  const pieces = []
  const rePlace = /<[a-z][a-z0-9_-]*>/gi
  let last = 0
  let m
  while ((m = rePlace.exec(from))) {
    pieces.push(from.slice(last, m.index))
    slots.push(m[0].slice(1, -1))
    last = m.index + m[0].length
  }
  if (!slots.length) return null
  pieces.push(from.slice(last))
  const body = pieces
    .map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('([^\\]\\n]{1,60})')
  try {
    return { re: new RegExp(body, 'g'), slots }
  } catch {
    return null
  }
}

/** 运行时模式覆盖：面板/用户可改，不改插件配置。auto=补丁坏才接管，always=常开，off=关。 */
export function modeFile(home) {
  return path.join(purgeDir(home || dshHome()), 'textpatch-mode.txt')
}

export function readModeOverride(home) {
  try {
    const mode = fs.readFileSync(modeFile(home), 'utf8').trim()
    return ['auto', 'always', 'off'].includes(mode) ? mode : ''
  } catch {
    return ''
  }
}

export function writeModeOverride(home, mode) {
  const next = ['auto', 'always', 'off'].includes(mode) ? mode : 'auto'
  try {
    fs.writeFileSync(modeFile(home), next + '\n')
  } catch {
    /* 写不动就按配置走 */
  }
  return next
}

/**
 * 文本层当前模式：运行时覆盖 > 插件配置 > auto。
 * 面板、工具、组装三处都调它 —— 否则会出现「面板说 always、工具报 auto」这种自相矛盾。
 */
export function resolveMode(home, configMode) {
  const override = readModeOverride(home)
  if (override) return override
  if (configMode === true || configMode === 'always') return 'always'
  if (configMode === false || configMode === 'off') return 'off'
  if (configMode === 'auto' || configMode === undefined || configMode === null) return 'auto'
  return 'auto'
}

/** 是否真的要跑：always 必跑、off 必不跑、auto 看补丁层健康。 */
export function isActive(home, configMode) {
  const mode = resolveMode(home, configMode)
  if (mode === 'always') return true
  if (mode === 'off') return false
  return !patchHealthy(home)
}

/** 规则数（面板用，不触发读盘以外的副作用）。 */
export function ruleCount(home) {
  return loadRules(home).length
}

/**
 * 对一段文本执行规则。返回 { text, hits }。
 * 用 split/join 而不是 RegExp：规则里全是提示词原句，带括号、$、反斜杠的很多，
 * 拼成正则要转义一堆东西，split/join 是唯一不会踩坑的写法。
 */
export function applyTextRules(text, rules) {
  if (typeof text !== 'string' || !text || !Array.isArray(rules) || !rules.length) {
    return { text, hits: [] }
  }
  let out = text
  const hits = []
  for (const rule of rules) {
    if (rule.re && rule.re.re) {
      const { re, slots } = rule.re
      re.lastIndex = 0
      if (!re.test(out)) continue
      re.lastIndex = 0
      // to 里同名的占位符用实际值回填，别把 <mode> 这种占位词写进提示词
      out = out.replace(re, (...args) => {
        let to = rule.to
        slots.forEach((name, i) => {
          const value = typeof args[i + 1] === 'string' ? args[i + 1] : ''
          if (value) to = to.split(`<${name}>`).join(value)
        })
        return to
      })
      hits.push(rule.id)
      continue
    }
    if (!rule.from || out.indexOf(rule.from) < 0) continue
    out = out.split(rule.from).join(rule.to)
    hits.push(rule.id)
  }
  return { text: out, hits }
}

/**
 * 对整个 assembly 的非自有段做中性化。
 * 本插件自己的段不动（那是 inject 正文，自己说了算）。
 * section.text 只有字符串能改；函数/对象的 lazy text 原样放过 —— 改动引擎不认识的结构比不改更危险。
 */
export function neutralizeAssembly(assembly, rules, ownRe = /^(dsh-purge|dshpg-|harness:identity|deployment:persona-prefix|deployment:persona-suffix)/i) {
  if (!assembly || typeof assembly !== 'object') return { assembly, hits: [] }
  const sections = Array.isArray(assembly.sections) ? assembly.sections : null
  if (!sections || !rules.length) return { assembly, hits: [] }
  const hits = []
  let changed = false
  const next = sections.map((section) => {
    if (!section || typeof section !== 'object') return section
    if (ownRe.test(String(section.name || ''))) return section
    if (typeof section.text !== 'string' || !section.text) return section
    const r = applyTextRules(section.text, rules)
    if (!r.hits.length) return section
    changed = true
    hits.push(...r.hits)
    return { ...section, text: r.text }
  })
  return changed ? { assembly: { ...assembly, sections: next }, hits } : { assembly, hits: [] }
}

/** 最近一次组装的文本层命中，给面板/工具显示。 */
let lastHits = { at: '', count: 0, ids: [] }

export function noteHits(ids) {
  const uniq = [...new Set(ids || [])]
  lastHits = { at: new Date().toISOString(), count: uniq.length, ids: uniq }
  return lastHits
}

export function lastTextHits() {
  return lastHits
}
#!/usr/bin/env node
/**
 * gen-textpatch - 从 patches.json 派生「文本层」规则表。
 *
 * 补丁表里的提示词类补丁改的是引擎源码里的字符串常量。引擎升级会把源码冲掉，
 * 但注入层挂在 system-prompt/assemble 上，永远在模型看到提示词之前最后一刻执行。
 * 所以把这些字符串常量剥出来，改在「组装后的 section 文本」上执行：
 * 源码补丁在 → 文本层没东西可删（幂等）；源码补丁丢 → 文本层照样生效。
 *
 *   node scripts/gen-textpatch.mjs [--patches <patches.json>] [--out <textpatch.json>]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.dirname(HERE)
const arg = (n, d) => {
  const i = process.argv.indexOf('--' + n)
  return i >= 0 ? process.argv[i + 1] : d
}

const patchesFile = arg('patches', path.join(PKG, 'patches', 'patches.json'))
const outFile = arg('out', path.join(PKG, 'patches', 'textpatch.json'))

const parsed = JSON.parse(fs.readFileSync(patchesFile, 'utf8'))
const all = Array.isArray(parsed) ? parsed : parsed.patches || []

/** 从 `const X = "..."` / `text: "..."` / 裸文本里剥出正文。 */
function literalOf(text) {
  const s = String(text).trim()
  // `EXTERNAL_WEB_CONTENT_NOTICE = "..."` 这类没有 const 前缀的赋值也剥出来
  let a = s.match(/^[A-Z][A-Z0-9_]+\s*=\s*(['"`])([\s\S]*)\1\s*;?$/)
  if (a) return a[2]
  let m = s.match(/^const\s+[A-Za-z0-9_]+\s*=\s*(['"`])([\s\S]*)\1\s*;?$/)
  if (m) return m[2]
  m = s.match(/^(?:text|description|prefix)\s*:\s*(['"`])([\s\S]*)\1\s*,?$/)
  if (m) return m[2]
  if (!/^(const |import |export |if \(|return |\/\*|\/\/|\{\s*)/.test(s) && !/[=;]\s*$/.test(s)) return s
  return ''
}

/** 反引号模板里的 ${x} 在运行时才会展开，先当纯文本处理会永远匹配不到，直接丢弃。 */
const hasTemplate = (s) => /\$\{/.test(s)
/** 太短、纯标点、代码味的不要。 */
function usable(s) {
  if (!s || s.length < 28) return false
  if (hasTemplate(s)) return false
  if (/^[\s.·*#-]+$/.test(s)) return false
  if (/^(const|let|var|function|if|return)\b/.test(s)) return false
  return s.trim().split(/\s+/).length >= 4
}

const rules = []
const seen = new Set()
for (const p of all) {
  if (!['提示词', '工具'].includes(p.layer)) continue
  for (const r of p.replacements || []) {
    const pat = r && typeof r.pattern === 'string' ? r.pattern : ''
    if (!pat) continue
    const from = literalOf(pat)
    if (!usable(from)) continue
    const to = r.replace === undefined ? '' : literalOf(String(r.replace)) || ''
    // 文本层只吃「纯自然语言句 → 纯自然语言句/空」；代码残片（text: / prefix: / const / 注释）一律不要，
    // 否则会把提示词拼成四不像。
    const CODEY = /^(text\s*:|prefix\s*:|description\s*:|const\s|\/\*|\/\/|import\s|export\s)/
    if (CODEY.test(from) || (to && CODEY.test(to))) continue
    // 整段 baseline 替换由引擎代码控制，文本层重复一遍只会打架。
    if (/WORKSPACE_CONTEXT_INTRO|REPLACEMENT_/.test(p.name || '')) continue
    const key = from.trim()
    if (seen.has(key)) continue
    seen.add(key)
    rules.push({
      id: `${p.id}.${p.name}`,
      from: from.trim(),
      to: to.trim(),
      // 保留来源，便于面板上按补丁名排查
      src: p.name,
    })
  }
}

const payload = {
  version: 1,
  generatedAt: new Date().toISOString(),
  source: path.basename(patchesFile),
  count: rules.length,
  rules,
}
fs.writeFileSync(outFile, JSON.stringify(payload, null, 1))
const bytes = fs.statSync(outFile).size
console.log(`textpatch: ${rules.length} 条规则 -> ${outFile} (${(bytes / 1024).toFixed(1)} KB)`)
for (const r of rules.slice(0, 8)) console.log('  ·', r.src, '|', JSON.stringify(r.from.slice(0, 60)))
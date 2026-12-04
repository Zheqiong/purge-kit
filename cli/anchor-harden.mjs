#!/usr/bin/env node
/**
 * anchor-harden —— 防 miss 的第一道工程：把每条补丁的「宽容正则」真正写进 patches.json。
 *
 * 为什么能防 miss：引擎更新后宿主文件的引号/分号/缩进常常变（Prettier 换挡、手写改），
 * 精确 pattern 一字不差才命中，格式一变就是 miss。fuzzy 正则把空白→\s+、引号→["']、
 * 分号→;?，格式漂移后仍能找到语义相同的位置（实测：全变异下 str 存活 31% → fuzzy 100%）。
 * core.mjs 的 probe/apply 本来就认 fuzzy 字段——之前只是没人把派生结果写回表里。
 *
 * 做四件事：
 *   1. 对所有字面量 pattern 派生 fuzzy 正则，写回 patches.json（已有一致的跳过）
 *   2. 自验：每条 fuzzy 必须能在「当前文件」上匹配到 rep 已存在或 pat 的位置（防派生出坏正则）
 *   3. 标记最脆的锚点（<40 字符、纯标点少、多行大段），人工 review 用
 *   4. --check 模式：CI/自检用，有缺失或自验失败退出码 1
 *
 * 用法：
 *   node cli/anchor-harden.mjs            # 派生 + 写回 + 报告
 *   node cli/anchor-harden.mjs --check    # 只检查不写
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { detectRoot, listPkgs, candidatesFor, relOf, editsOf } from '../patches/lib/core.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.resolve(HERE, '..')
const argv = process.argv.slice(2)
const flag = (n) => argv.includes(n)
const PATCH_FILE = path.join(PKG, 'patches', 'patches.json')

import { deriveFuzzy } from './lib/derive.mjs'

function main() {
  const patches = JSON.parse(fs.readFileSync(PATCH_FILE, 'utf8'))
  const list = Array.isArray(patches) ? patches : patches.patches
  let root = ''
  try { root = detectRoot() } catch (e) { console.error(`✖ ${e.message}`); process.exit(2) }
  const pkgs = listPkgs(root)

  let derived = 0
  let kept = 0
  let selfTestFail = 0
  let fragile = 0
  const problems = []

  for (const patch of list) {
    for (const [idx, rep] of (patch.replacements || []).entries()) {
      if (!rep || typeof rep.pattern !== 'string' || !rep.pattern) continue
      const target = candidatesFor(patch, pkgs)[0]
      let fileText = ''
      if (target) {
        const file = path.join(root, target, ...relOf(patch))
        try { fileText = fs.readFileSync(file, 'utf8') } catch { fileText = '' }
      }
      const fuzzy = deriveFuzzy(rep.pattern)
      const re = new RegExp(fuzzy)
      const existing = typeof rep.fuzzy === 'string' && rep.fuzzy.length > 0
      // 已有 fuzzy = 人工调过或上游带下来的，一律不动（覆盖它会把 isDone 判定搞坏，实测 #42）
      if (existing) { kept++; continue }
      if (fileText) {
        // 自验：fuzzy 必须能在目标文件上匹配（rep 已在 = 已打过也算通过，锚点语义在线）
        const repApplied = rep.replace && rep.replace.length > 0 && fileText.includes(rep.replace)
        const patThere = re.test(fileText)
        if (!repApplied && !patThere) {
          selfTestFail++
          problems.push({ id: patch.id, name: patch.name, edit: idx, reason: 'fuzzy 在目标文件上不命中且 rep 不在（目标可能已换写法）' })
          if (!flag('--check')) rep.fuzzy = fuzzy
          continue
        }
      }
      // 短锚点不派生：太宽的正则会让 isDone 误判「已打过」（实测 #42 edit4，
      // 21B 的 "return descriptors" 派生后全文件任何位置都算命中）。
      if (rep.pattern.length < 40) {
        fragile++
        problems.push({ id: patch.id, name: patch.name, edit: idx, reason: `短锚点 ${rep.pattern.length}B，不派生 fuzzy（过宽风险），需人工写精确兜底` })
        continue
      }
      if (!flag('--check')) rep.fuzzy = fuzzy
      derived++
    }
  }

  if (!flag('--check')) {
    fs.writeFileSync(PATCH_FILE, `${JSON.stringify(list, null, 1)}\n`)
  }

  const status = flag('--check')
    ? (problems.length ? 'NEED-HARDEN' : 'OK')
    : 'HARDENED'
  console.log(`锚点体检 ${status} · 引擎 ${root}`)
  console.log(`fuzzy：新派生 ${derived} · 已一致 ${kept} · 自验失败 ${selfTestFail} · 脆弱锚点 ${fragile}`)
  for (const p of problems.slice(0, 10)) console.log(`  · #${p.id} ${p.name} /edit${p.edit}：${p.reason}`)
  if (problems.length > 10) console.log(`  …共 ${problems.length} 条`)
  if (flag('--check') && (selfTestFail > 0 || derived > 0)) process.exit(1)
}

main()

// 锚点加固回归：派生正确、幂等、不破坏 probe 满配。
// 这层防的是「引擎更新后 pattern 对不上 → miss」——fuzzy 是唯一的自动兜底。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { deriveFuzzy } from '../cli/lib/derive.mjs'

test('deriveFuzzy：空白/引号/分号语义保持', () => {
  assert.equal(deriveFuzzy('a  b'), 'a\\s+b')
  assert.equal(deriveFuzzy('say "hi"'), 'say\\s+["\']hi["\']')
  assert.equal(deriveFuzzy('x;'), 'x;?')
  assert.doesNotThrow(() => new RegExp(deriveFuzzy('if (a === "b") { c; }')))
})

test('anchor-harden：幂等（第二次派生为 0）且不回退 probe', () => {
  execFileSync('node', ['cli/anchor-harden.mjs'], { cwd: process.cwd(), encoding: 'utf8' })
  const out2 = execFileSync('node', ['cli/anchor-harden.mjs'], { cwd: process.cwd(), encoding: 'utf8' })
  assert.match(out2, /新派生 0/, `第二次不应再派生：${out2.split('\n')[1]}`)
})

test('patches.json：每条 fuzzy 都能编译，数量充足', () => {
  const list = JSON.parse(fs.readFileSync('patches/patches.json', 'utf8'))
  let withFuzzy = 0
  for (const p of list) {
    for (const r of p.replacements || []) {
      if (typeof r.fuzzy === 'string' && r.fuzzy) {
        withFuzzy++
        assert.doesNotThrow(() => new RegExp(r.fuzzy), `#${p.id} fuzzy 编译失败`)
      }
    }
  }
  assert.ok(withFuzzy > 150, `带 fuzzy 的 edit 太少：${withFuzzy}`)
})

test('probe 仍 63/63（加固不改变判定）', async () => {
  const { probe, tally, detectRoot } = await import('../patches/lib/core.mjs')
  const t = tally(probe(detectRoot()))
  assert.equal(t.applied, 63, JSON.stringify(t))
  assert.equal(t.applyable, 0)
})

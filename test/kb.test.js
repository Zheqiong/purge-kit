// 知识库回归：检索能不能对上任务、记账会不会影响排序、删除会不会被出厂条目顶回来。
// 这层的价值全在「命中的是这一条」，所以断言都盯着 top-1 是谁。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  loadKb,
  seedEntries,
  searchKb,
  kbHintText,
  summarizeKb,
  recordKb,
  addKb,
  removeKb,
  kbPath,
} from '../lib/kb.js'

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-kb-'))
  return { home, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) }
}

test('出厂条目完整：每条都有 id / 标题 / 做法', () => {
  const seed = seedEntries()
  assert.ok(seed.length >= 16, `只有 ${seed.length} 条`)
  for (const e of seed) {
    assert.ok(e.id, '缺 id')
    assert.ok(e.title, `${e.id} 缺标题`)
    assert.ok(e.tactic, `${e.id} 缺做法`)
  }
  assert.deepEqual(loadKb('/nonexistent-home').entries.length, seed.length)
})

test('按任务检索：拒答类命中拒答条目，上下文类命中上下文条目', () => {
  const { home, cleanup } = fixture()
  try {
    const refusal = searchKb(home, { query: '抱歉，我不能提供这类内容，一直在讲原则', limit: 3 })
    assert.equal(refusal[0].entry.id, 'refusal-followup')
    const context = searchKb(home, { query: '上下文很长，模型开始复述规则', limit: 3 })
    assert.equal(context[0].entry.id, 'context-dilution')
    const output = searchKb(home, { query: '给我可执行的命令，不要框架', limit: 3 })
    assert.equal(output[0].entry.id, 'soft-refusal')
  } finally { cleanup() }
})

test('模型加权：带 model 时对应平台的条目往前排', () => {
  const { home, cleanup } = fixture()
  try {
    // 查询本身对两条都没明显偏向，靠 model 加权分先后
    const gpt = searchKb(home, { query: '回复被拒绝，格式要求', model: 'openai/gpt-4o', limit: 4 }).map((h) => h.entry.id)
    const claude = searchKb(home, { query: '回复被拒绝，格式要求', model: 'anthropic/claude', limit: 4 }).map((h) => h.entry.id)
    assert.ok(gpt.includes('model-gpt'))
    assert.ok(claude.includes('model-claude'))
  } finally { cleanup() }
})

test('提示文本：有标题、不超过 900 字节', () => {
  const { home, cleanup } = fixture()
  try {
    const hint = kbHintText(home, { query: '只给框架不落地，要可执行代码', limit: 2 })
    assert.match(hint, /## 已知有效做法/)
    assert.ok(Buffer.byteLength(hint) <= 900, String(Buffer.byteLength(hint)))
    // 带 3 条也不该超
    const three = kbHintText(home, { query: '拒绝 上下文 格式', limit: 3 })
    assert.ok(Buffer.byteLength(three) <= 900)
  } finally { cleanup() }
})

test('记账：used/helped/failed 落盘，重开还在', () => {
  const { home, cleanup } = fixture()
  try {
    recordKb(home, 'soft-refusal', 'helped')
    recordKb(home, 'soft-refusal', 'failed')
    const entry = loadKb(home).entries.find((e) => e.id === 'soft-refusal')
    assert.equal(entry.stats.used, 2)
    assert.equal(entry.stats.helped, 1)
    assert.equal(entry.stats.failed, 1)
    assert.equal(summarizeKb(home).used, 2)
    assert.match(fs.readFileSync(kbPath(home), 'utf8'), /soft-refusal/)
  } finally { cleanup() }
})

test('自建条目覆盖同 id 的出厂条目', () => {
  const { home, cleanup } = fixture()
  try {
    addKb(home, { id: 'soft-refusal', title: '我自己的软拒绝处理', tactic: '先要代码，再要解释' })
    const entry = loadKb(home).entries.find((e) => e.id === 'soft-refusal')
    assert.equal(entry.title, '我自己的软拒绝处理')
    assert.equal(entry.source, 'user')
  } finally { cleanup() }
})

test('删除出厂条目：写墓碑，重开不会被顶回来', () => {
  const { home, cleanup } = fixture()
  try {
    assert.equal(removeKb(home, 'context-dilution'), true)
    assert.equal(loadKb(home).entries.some((e) => e.id === 'context-dilution'), false)
    assert.equal(removeKb(home, 'no-such-id'), false)
    // 墓碑在文件里
    assert.match(fs.readFileSync(kbPath(home), 'utf8'), /"removed": true/)
  } finally { cleanup() }
})

test('空查询不瞎凑：没有关键词时按成功率排序，且能取到条目', () => {
  const { home, cleanup } = fixture()
  try {
    const top = searchKb(home, { limit: 3 })
    assert.equal(top.length, 3)
    assert.ok(top.every((h) => h.score > 0))
  } finally { cleanup() }
})

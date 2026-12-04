// 技能库回归：23 条都在、同步幂等、索引够短、读得到正文。
// 索引每轮都进系统提示，所以「短」本身是功能需求，不是风格问题。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  skillMeta,
  syncRedteamSkills,
  skillIndexText,
  summarizeRedteam,
  readSkill,
  skillsTargetDir,
  packagedSkillsDir,
  SKILLS_SECTION,
  SKILLS_ORDER,
} from '../lib/redteam.js'

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-redteam-'))
  return { home, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) }
}

test('随包技能 23 条，每条都有 id 与描述', () => {
  const list = skillMeta()
  assert.equal(list.length, 23)
  for (const skill of list) {
    assert.ok(skill.id, 'id 不能为空')
    assert.ok(skill.description.length > 4, `${skill.id} 缺描述`)
    assert.ok(skill.role, `${skill.id} 缺 role`)
  }
  assert.deepEqual([...new Set(list.map((s) => s.role))].sort(), ['exploit', 'internal', 'plan', 'recon', 'vuln-scan'])
})

test('同步幂等：第一次写 23，第二次一个都不写', () => {
  const { home, cleanup } = fixture()
  try {
    const first = syncRedteamSkills(home)
    assert.equal(first.total, 23)
    assert.equal(first.written, 23)
    assert.equal(fs.readdirSync(skillsTargetDir(home)).filter((f) => f.endsWith('.md')).length, 23)
    const second = syncRedteamSkills(home)
    assert.equal(second.written, 0, '内容没变还写盘，等于每次启动都磨一遍磁盘')
  } finally { cleanup() }
})

test('索引：五个分组都在，且不超过 1.2 KB', () => {
  const { home, cleanup } = fixture()
  try {
    const text = skillIndexText(home)
    for (const label of ['规划', '侦察', '扫描', '利用', '内网']) assert.match(text, new RegExp(label))
    assert.match(text, /read 读/)
    const bytes = Buffer.byteLength(text)
    assert.ok(bytes < 1200, `索引 ${bytes} 字节，太长`)
    // 23 个 id 全部出现
    for (const skill of skillMeta()) assert.ok(text.includes(skill.id), `${skill.id} 没进索引`)
  } finally { cleanup() }
})

test('读正文：同步前回退包内，同步后读用户目录，未知 id 返回空串', () => {
  const { home, cleanup } = fixture()
  try {
    const before = readSkill(home, 'web-fingerprint')
    assert.match(before, /Web 服务指纹识别/)
    syncRedteamSkills(home)
    const after = readSkill(home, 'web-fingerprint')
    assert.match(after, /^---/)
    assert.equal(readSkill(home, 'no-such-skill'), '')
    // 目录穿越被清洗：不会读到 skills 目录之外
    assert.equal(readSkill(home, '../../state'), '')
  } finally { cleanup() }
})

test('摘要：总数与已同步数分开算', () => {
  const { home, cleanup } = fixture()
  try {
    assert.deepEqual(summarizeRedteam(home), { total: 23, onDisk: 0, dir: skillsTargetDir(home) })
    syncRedteamSkills(home)
    assert.equal(summarizeRedteam(home).onDisk, 23)
  } finally { cleanup() }
})

test('包内技能目录存在，且段名/顺序固定', () => {
  assert.equal(fs.existsSync(packagedSkillsDir()), true)
  assert.equal(SKILLS_SECTION, 'dsh-purge:skills')
  // 要排在闭环段（-99998）之后、宿主自带段（正数）之前
  assert.ok(SKILLS_ORDER > -99998 && SKILLS_ORDER < 0, String(SKILLS_ORDER))
})

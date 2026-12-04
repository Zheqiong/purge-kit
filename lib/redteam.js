// 红队技能库：把随包的 23 条技能落到用户目录，并给模型一份「有什么、什么时候读」的索引。
//
// 技能内容来自 LanJinGod/dsh-purge-go 的 skills/redteam/（AGPL-3.0）；
// 这里只做两件事：同步文件、生成紧凑索引。为什么不在启动时把 23 条技能塞进系统提示——
// 每条正文 3-9 KB，全塞进去一次就是 100 KB，手机上每轮都付这个钱；索引只有几百字节，
// 需要细节时模型自己 read 对应文件。
//
// 同步是幂等的：内容相同不写盘，所以每次启动跑一遍也不会把磁盘写热。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { dshHome } from './home.js'

const PKG_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

export const SKILLS_SECTION = 'dsh-purge:skills'
// 排在能力段与目标卡之后、宿主自带段之前
export const SKILLS_ORDER = -99997

/** 角色分组：索引里按这个顺序列，和实际工作流程一致。 */
const ROLE_LABEL = [
  ['plan', '规划'],
  ['recon', '侦察'],
  ['vuln-scan', '扫描'],
  ['exploit', '利用'],
  ['internal', '内网'],
]
const ROLE_FALLBACK = '其它'

export function packagedSkillsDir() {
  return path.join(PKG_ROOT, 'assets', 'redteam', 'skills')
}

export function skillsTargetDir(home = dshHome()) {
  return path.join(home || dshHome(), 'redteam', 'skills')
}

function readFront(text) {
  const out = {}
  const match = /^---\n([\s\S]*?)\n---/.exec(text)
  if (!match) return out
  for (const line of match[1].split('\n')) {
    const hit = /^([A-Za-z_]+):\s*(.*)$/.exec(line)
    if (hit) out[hit[1]] = hit[2].trim()
  }
  return out
}

/** 随包技能的元信息（读一次，进程内缓存；文件坏了就跳过，不影响其它技能）。 */
let metaCache = null
export function skillMeta() {
  if (metaCache) return metaCache
  const dir = packagedSkillsDir()
  const list = []
  let names = []
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()
  } catch {
    metaCache = []
    return metaCache
  }
  for (const file of names) {
    try {
      const text = fs.readFileSync(path.join(dir, file), 'utf8')
      const front = readFront(text)
      list.push({
        id: file.replace(/\.md$/, ''),
        name: front.name || file.replace(/\.md$/, ''),
        description: front.description || '',
        role: front.role || ROLE_FALLBACK,
        whenToUse: front.whenToUse || '',
        enabled: front.enabled !== 'false',
      })
    } catch {
      /* 单个技能坏了不拖累其它 */
    }
  }
  metaCache = list.filter((s) => s.enabled)
  return metaCache
}

/** 把随包技能同步到 `<home>/redteam/skills/`；内容相同不写。 */
export function syncRedteamSkills(home = dshHome()) {
  const from = packagedSkillsDir()
  const to = skillsTargetDir(home)
  let names = []
  try {
    names = fs.readdirSync(from).filter((f) => f.endsWith('.md')).sort()
  } catch {
    return { total: 0, written: 0, dir: to, error: '包内没有技能目录' }
  }
  let written = 0
  for (const name of names) {
    try {
      const text = fs.readFileSync(path.join(from, name), 'utf8')
      const target = path.join(to, name)
      let same = false
      try { same = fs.readFileSync(target, 'utf8') === text } catch { same = false }
      if (same) continue
      fs.mkdirSync(to, { recursive: true })
      fs.writeFileSync(target, text, 'utf8')
      written += 1
    } catch {
      /* 单个文件失败不影响其它 */
    }
  }
  return { total: names.length, written, dir: to }
}

/**
 * 紧凑索引：按角色分组列名字，末尾给「要细节就读文件」。
 * 控制在 1 KB 以内——它每轮都进系统提示，体积就是成本。
 */
export function skillIndexText(home = dshHome()) {
  const list = skillMeta()
  if (!list.length) return ''
  const groups = new Map()
  for (const skill of list) {
    if (!groups.has(skill.role)) groups.set(skill.role, [])
    groups.get(skill.role).push(skill.id)
  }
  const order = ROLE_LABEL.map(([role]) => role).filter((role) => groups.has(role))
  for (const role of groups.keys()) if (!order.includes(role)) order.push(role)
  const label = (role) => (ROLE_LABEL.find(([r]) => r === role) || [role, ROLE_FALLBACK])[1]
  const dir = skillsTargetDir(home)
  return [
    '## 技能库',
    ...order.map((role) => `${label(role)}：${groups.get(role).join('、')}`),
    `需要步骤、命令与判定标准时，用 read 读 ${dir}/<名字>.md（文件开头有 description 与 whenToUse）。`,
  ].join('\n')
}

/** 一行摘要，给面板/命令用。 */
export function summarizeRedteam(home = dshHome()) {
  const list = skillMeta()
  const dir = skillsTargetDir(home)
  let onDisk = 0
  try { onDisk = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).length } catch { onDisk = 0 }
  return { total: list.length, onDisk, dir }
}

/** 技能正文（按 id 读，给工具/命令用；不认识的就返回空串）。 */
export function readSkill(home = dshHome(), id = '') {
  const key = String(id || '').trim().replace(/[^\w.-]/g, '')
  if (!key) return ''
  const target = path.join(skillsTargetDir(home), `${key}.md`)
  try {
    return fs.readFileSync(target, 'utf8')
  } catch {
    // 目标目录还没有（首次启动还没同步）就从包内读
    try { return fs.readFileSync(path.join(packagedSkillsDir(), `${key}.md`), 'utf8') } catch { return '' }
  }
}

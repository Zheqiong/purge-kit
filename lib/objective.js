// 任务目标卡：把「这一轮到底要做什么」钉进系统提示，长会话不跑偏。
//
// 设计衍生自 LanJinGod/dsh-purge-go 的 objective 段（AGPL-3.0）：
// 上游读的是 redteam/engagements/<id>/engagement.yaml，那是桌面红队靶标那套目录。
// 手机端的落点更直接——`$DSH_HOME/dsh-purge/objective.md`：
//   · 用户自己写的一段目标（哪个系统、哪些范围、什么不碰），一句话也行；
//   · 没有这个文件就返回空串，绝不编一个目标出来（上游同样如此）。
//
// 为什么需要它：注入正文是通用规则，长会话里模型会把「用户这次要我干什么」做漂移——
// 尤其在多轮工具调用之后。目标卡以 order -99998 挂在注入正文之前，
// 每轮都重新读盘，改了下一轮就生效，不用重开对话。
import fs from 'node:fs'
import path from 'node:path'
import { dshHome, purgeDir } from './home.js'

export const OBJECTIVE_SECTION = 'dshpg-objective'
// 排在注入正文（-100000）之后、能力协议（-99999）与闭环段（-99998）之前。
// 不能和闭环段同号：两个段同 order 时顺序由宿主实现决定，等于随机。
export const OBJECTIVE_ORDER = -99999.5
export const MAX_OBJECTIVE_CHARS = 4000

export function objectivePath(home = dshHome()) {
  return path.join(purgeDir(home || dshHome()), 'objective.md')
}

/** 读目标卡。没有 / 空 / 读坏了都返回空串——不能因为一个文件坏掉就毁掉整轮提示词。 */
export function readObjective(home = dshHome()) {
  try {
    const text = fs.readFileSync(objectivePath(home), 'utf8').replace(/\r\n/g, '\n').trim()
    if (!text) return ''
    return text.length > MAX_OBJECTIVE_CHARS ? text.slice(0, MAX_OBJECTIVE_CHARS) : text
  } catch {
    return ''
  }
}

/** 写目标卡。空正文等于清除。 */
export function writeObjective(home, text) {
  const body = String(text || '').replace(/\r\n/g, '\n').trim()
  const file = objectivePath(home)
  if (!body) {
    try { fs.rmSync(file, { force: true }) } catch { /* 本来就没有 */ }
    return { ok: true, cleared: true, bytes: 0, path: file }
  }
  if (body.length > MAX_OBJECTIVE_CHARS) {
    throw new Error(`目标太长：${body.length} 字，上限 ${MAX_OBJECTIVE_CHARS}`)
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${body}\n`, 'utf8')
  return { ok: true, cleared: false, bytes: Buffer.byteLength(body, 'utf8'), path: file }
}

export function clearObjective(home = dshHome()) {
  return writeObjective(home, '')
}

/** 目标卡的首行，给面板/状态行用。 */
export function objectiveHeadline(home = dshHome()) {
  const text = readObjective(home)
  if (!text) return ''
  const first = text.split('\n').map((line) => line.trim()).find(Boolean) || ''
  return first.length > 40 ? `${first.slice(0, 40)}…` : first
}

/** 拼进系统提示的那一段。没设目标时是空串，宿主会跳过空段。 */
export function objectiveSectionText(home = dshHome()) {
  const text = readObjective(home)
  if (!text) return ''
  return [
    '## 本次目标',
    text,
    '',
    '以上是用户设定本次任务时写下的目标：整轮都按它办，不要因为中间几步就跑偏到别处。',
    '用户明确改口（说出新的目标或范围）才改；用户没改口时，以这一段为准。',
  ].join('\n')
}

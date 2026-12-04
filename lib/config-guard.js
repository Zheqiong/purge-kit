// Profile 配置守护：快照、体积暴跌检测、保留新模型的合并恢复。
//
// 宿主切换模型时可能把 cordis.patch.yml 整体重写成一个只有 agent-default-model 的小文件，
// provider / apiKeyEnv / 权限等配置全被吃掉。单纯恢复旧文件会把用户刚选的模型切回去，
// 所以这里只把「新文件里的模型选择」盖回最近健康快照。
//
// 设计参考 dshgo-purge 的配置守护思路（MIT）；实现按本仓库的状态与自检接口重写。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { dshHome } from './home.js'

export const HISTORY_KEEP = 20
export const SHRINK_RATIO = 0.3

export function profileFile(home = dshHome(), profile = 'web') {
  return path.join(home || dshHome(), 'profiles', profile, 'cordis.patch.yml')
}

function historyDir(home, profile) {
  return path.join(home || dshHome(), 'profiles', profile, '.config-history')
}

const readText = (file) => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }
const writeText = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, file)
}

function snapshots(dir) {
  try {
    return fs.readdirSync(dir)
      .filter((n) => /^\d{4}-.*\.yml$/.test(n) && !n.startsWith('suspect-'))
      .map((n) => path.join(dir, n))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  } catch { return [] }
}

function prune(dir) {
  for (const file of snapshots(dir).slice(HISTORY_KEEP)) {
    try { fs.rmSync(file, { force: true }) } catch { /* 删不掉就下次 */ }
  }
}

function sha(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}

export function countEntries(text) {
  return (String(text || '').match(/^- id:/gm) || []).length
}

/** 取顶层 `- id: xxx` 的完整 entry，含到下一个 entry 之前的所有行。 */
export function entryBlock(text, id) {
  const lines = String(text || '').split('\n')
  const out = []
  let on = false
  for (const line of lines) {
    if (new RegExp(`^- id:\\s*${id}\\s*$`).test(line)) { on = true; out.push(line); continue }
    if (on && /^- id:\s*/.test(line)) break
    if (on) out.push(line)
  }
  while (out.length && !out[out.length - 1].trim()) out.pop()
  return out.join('\n')
}

/**
 * 把 small 里的 agent-default-model 盖到 good 上；small 没有这段时返回空串。
 * 这是「保住用户刚选的模型」的关键，不能整份回滚。
 */
export function mergeModelSelection(small, good) {
  const current = entryBlock(small, 'agent-default-model')
  if (!current) return ''
  const blocks = String(good || '').split(/^(?=- id:)/m)
  const index = blocks.findIndex((b) => /^- id:\s*agent-default-model\s*$/m.test(b))
  if (index < 0) return ''
  blocks[index] = `${current}\n`
  const merged = blocks.join('')
  return merged.endsWith('\n') ? merged : `${merged}\n`
}

function saveSnapshot(dir, text) {
  const size = Buffer.byteLength(text)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const file = path.join(dir, `${stamp}-${size}B.yml`)
  // 同一秒多次调用不互相覆盖；内容摘要也避免「同尺寸不同内容」被覆盖
  writeText(fs.existsSync(file) ? path.join(dir, `${stamp}-${size}B-${sha(text).slice(0, 8)}.yml`) : file, text)
  writeText(path.join(dir, '.last-sha'), `${sha(text)}\n`)
  prune(dir)
  return size
}

/**
 * 跑一次守护。
 * @returns {{ok:boolean, action:string, size:number, lastGood:number, after?:number, entries?:number, reason?:string}}
 */
export function guardProfile(opts = {}) {
  const home = opts.home || dshHome()
  const profile = opts.profile || 'web'
  const target = profileFile(home, profile)
  const dir = historyDir(home, profile)
  let size = 0
  let lastGood = 0
  try {
    const text = fs.readFileSync(target, 'utf8')
    size = Buffer.byteLength(text)
    fs.mkdirSync(dir, { recursive: true })
    lastGood = Number(readText(path.join(dir, '.last-good')).trim()) || 0

    // A. 暴跌：先留嫌疑现场，再从最近健康快照做「新模型 + 旧配置」合并
    if (lastGood > 0 && size < lastGood * SHRINK_RATIO) {
      try { writeText(path.join(dir, `suspect-${Date.now()}-${size}B.yml`), text) } catch { /* 现场留不下也继续 */ }
      const newest = snapshots(dir)[0]
      if (!newest) return { ok: false, action: 'truncated-no-snapshot', size, lastGood }
      const good = readText(newest)
      const merged = mergeModelSelection(text, good)
      if (merged && merged !== good) {
        writeText(target, merged)
        const after = saveSnapshot(dir, merged)
        writeText(path.join(dir, '.last-good'), `${after}\n`)
        return { ok: true, action: 'merged-restore', size, lastGood, after, entries: countEntries(merged) }
      }
      // small 没带模型段：无法证明用户改了模型，退回完整恢复
      writeText(target, good)
      const after = saveSnapshot(dir, good)
      writeText(path.join(dir, '.last-good'), `${after}\n`)
      return { ok: true, action: 'full-restore', size, lastGood, after, entries: countEntries(good) }
    }

    // B. 正常：内容没变就不写盘
    const currentSha = sha(text)
    if (readText(path.join(dir, '.last-sha')).trim() === currentSha) {
      return { ok: true, action: 'unchanged', size, lastGood }
    }
    saveSnapshot(dir, text)
    // 疑似损坏的版本不能成为下一次恢复基线
    if (!lastGood || size >= lastGood * SHRINK_RATIO) writeText(path.join(dir, '.last-good'), `${size}\n`)
    return { ok: true, action: 'snapshot', size, lastGood: lastGood || size }
  } catch (error) {
    return { ok: false, action: 'error', size, lastGood, reason: String(error?.message || error) }
  }
}

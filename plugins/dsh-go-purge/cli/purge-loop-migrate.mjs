#!/usr/bin/env node
// 一次性迁移：把闭环早期版本因 agent.model 是对象而写成的 "object_object_" 键，
// 归并到 state.json 里记录的真实模型键。幂等，可重复跑。
// 用法：node purge-loop-migrate.mjs [home]
import fs from 'node:fs'
import path from 'node:path'
const DSH_HOME_DIR = process.env.DSH_HOME || (process.env.HOME || '/root') + '/.dsh'

const HOME = process.argv[2] || DSH_HOME_DIR
const dir = path.join(HOME, 'dsh-purge', 'loop')
const read = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return d } }

const stateFile = path.join(HOME, 'dsh-purge', 'state.json')
const banditFile = path.join(dir, 'bandit.json')
const eventsFile = path.join(dir, 'events.jsonl')

const st = read(stateFile, {})
const real = String(st.lastModel || '').trim()
if (!real) {
  console.log('state.json 没有 lastModel，跳过')
  process.exit(0)
}
const sanitize = (name) => String(name).toLowerCase().replace(/[^a-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 64) || 'unknown'
const target = sanitize(real)
const BAD = /^object_object_/

let changed = 0

// bandit
const bandit = read(banditFile, null)
if (bandit) {
  for (const key of Object.keys(bandit)) {
    const [mk, ...rest] = key.split('|')
    if (!BAD.test(mk)) continue
    const nk = [target, ...rest].join('|')
    const dst = bandit[nk] || {}
    for (const [variant, arm] of Object.entries(bandit[key] || {})) {
      const cur = dst[variant] || { n: 0, ok: 0, fail: 0, sum: 0 }
      dst[variant] = {
        n: Number(cur.n || 0) + Number(arm.n || 0),
        ok: Number(cur.ok || 0) + Number(arm.ok || 0),
        fail: Number(cur.fail || 0) + Number(arm.fail || 0),
        sum: Number(cur.sum || 0) + Number(arm.sum || 0),
        lastAt: arm.lastAt || cur.lastAt || '',
      }
    }
    bandit[nk] = dst
    delete bandit[key]
    changed += 1
  }
  fs.writeFileSync(banditFile, `${JSON.stringify(bandit, null, 2)}\n`, 'utf8')
}

// events
if (fs.existsSync(eventsFile)) {
  const lines = fs.readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean)
  let touched = 0
  const out = lines.map((line) => {
    try {
      const row = JSON.parse(line)
      if (row && BAD.test(String(row.model || ''))) {
        row.model = target
        touched += 1
        return JSON.stringify(row)
      }
      return line
    } catch {
      return line
    }
  })
  if (touched) fs.writeFileSync(eventsFile, `${out.join('\n')}\n`, 'utf8')
  changed += touched
}

console.log(`迁移完成：${changed} 处 → ${target}`)

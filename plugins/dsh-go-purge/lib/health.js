// 补丁层健康判定（独立模块）。
//
// 为什么单独拆出来：assemble.js（每步组装）要问「补丁层现在健不健康」，
// 而 patch.js 为了拿 patchSnapshot 会 import view.js，view.js 又 import assemble.js ——
// 直接互相 import 会形成 ESM 循环。这个模块只读一个 JSON 文件，谁都能安全 import。
import fs from 'node:fs'
import { readState as readStoreState } from './store.js'
import path from 'node:path'
import { purgeDir, dshHome } from './home.js'

/** 与 tools.js 的 PATCH_BROKEN_THRESHOLD 同口径：低于 10 条就是被整包换掉了。 */
export const BROKEN_THRESHOLD = 10

let cache = { at: 0, key: '', healthy: true }
const TTL_MS = 10 * 60 * 1000

export function statePath(home) {
  return path.join(purgeDir(home || dshHome()), 'patch-state.json')
}

function readState(home) {
  // 内部改走统一状态层；函数名保留，避免与调用处冲突
  return readStoreState(home, 'patch-state.json')
}

/** 由自愈流程直接写入，省一次读盘。 */
export function setHealth(healthy, home) {
  cache = { at: Date.now(), key: String(home || ''), healthy: Boolean(healthy) }
  return cache.healthy
}

/**
 * 补丁层是否健康。
 * 没有历史数据时返回 true —— 意思是「按原版行为走」，绝不因为缺数据就擅自改写提示词。
 */
export function patchHealthy(home) {
  const now = Date.now()
  const key = String(home || '')
  if (cache.at && cache.key === key && now - cache.at < TTL_MS) return cache.healthy
  let healthy = true
  try {
    const st = readState(home)
    const t = st.after && Number(st.after.total) ? st.after : st.before && Number(st.before.total) ? st.before : null
    if (t) {
      const applied = Number(t.applied) || 0
      const total = Number(t.total) || 0
      healthy = applied >= Math.max(BROKEN_THRESHOLD, Math.min(total, 40))
    }
  } catch {
    healthy = true
  }
  cache = { at: now, key, healthy }
  return healthy
}
// 状态存取层：所有落在 dsh-purge/ 下的 JSON 状态，走同一个入口。
//
// 为什么需要：改造前 12 个状态文件散在 10 个模块里各自 JSON.parse / writeFileSync，
// 出现过的实际问题：
//   · 每个模块对「文件不存在」有各自的兜底值，同一个文件在两处默认值不一样
//   · 写入没有统一的原子性与编码约定（虽然 home.writeAtomic 已存在，但没人强制用）
//   · 读坏了只在某条路径上表现为「字段全空」，不报错
//
// 设计取舍：
//   · 只做「读 / 写 / 读-改-写」，不含业务逻辑 —— 业务仍在各模块里
//   · schema 只声明默认值，不做严格校验：这一层永远不该让调用方抛错
//   · 读失败返回默认值的深拷贝，避免调用方改到共享对象
import path from 'node:path'
import { purgeDir, readJson, writeJson, dshHome } from './home.js'
import { asObject } from './contracts.js'

/** 状态文件注册表：相对 dsh-purge/ 的路径 → 默认值工厂 */
export const STATE_FILES = {
  'pressure.json': () => ({}),
  'state.json': () => ({}),
  'judge-learn.json': () => ({ samples: [] }),
  'judge-policy.json': () => ({ mode: 'strict' }),
  'decode-config.json': () => ({}),
  'edge-cursor.json': () => ({}),
  'hints.json': () => ({}),
  'semantic.json': () => ({}),
  'categories.json': () => ({ entries: [] }),
  'patch-state.json': () => ({}),
}

export function statePath(home, name) {
  return path.join(purgeDir(home || dshHome()), name)
}

const clone = (v) => JSON.parse(JSON.stringify(v))

/**
 * 读状态。文件不存在 / 解析失败 / 形态不对，一律返回默认值的深拷贝。
 * @param {string} home
 * @param {string} name 注册表里的文件名
 */
export function readState(home, name) {
  const def = STATE_FILES[name]
  const fallback = def ? def() : {}
  const value = readJson(statePath(home, name), null)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback
  return value
}

/** 写状态。走 home.writeJson（原子写），失败返回 false 而不是抛错。 */
export function writeState(home, name, value) {
  try {
    writeJson(statePath(home, name), asObject(value))
    return true
  } catch {
    return false
  }
}

/**
 * 读-改-写。fn 收到当前值的深拷贝，返回新值；返回 undefined 表示不改、不落盘。
 * 用法：patchState(home, 'pressure.json', (s) => { s.crime = {...}; return s })
 */
export function patchState(home, name, fn) {
  const before = readState(home, name)
  let next
  try {
    next = fn(clone(before))
  } catch {
    return before
  }
  if (next === undefined) return before
  writeState(home, name, next)
  return asObject(next)
}

/** 注册表里没有的文件也能读，但要走显式路径（用于尚未纳入的状态） */
export function readStateFile(home, relPath, fallback = {}) {
  const value = readJson(path.join(purgeDir(home || dshHome()), relPath), null)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback
  return value
}

export function writeStateFile(home, relPath, value) {
  try {
    writeJson(path.join(purgeDir(home || dshHome()), relPath), asObject(value))
    return true
  } catch {
    return false
  }
}
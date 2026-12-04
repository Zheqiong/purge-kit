// 上游配置：换供应商只改一处（<DSH_HOME>/dsh-purge/upstream.json），proxy 与接线都读它。
//
// 为什么要单独一个文件：
//   · relay-min 是独立进程，改了要重启；把上游放在文件里，重启后仍然生效
//   · 接线（ensureWiring）也要知道「现在该把 provider 指向哪个上游」，
//     以前它把这行硬编码成 open.774966.xyz，换一家就整条链路看不懂
//
// 文件形态：
//   { "baseUrl": "https://api.example.com/v1", "apiKey": "" }
// apiKey 留空 = 用客户端带来的 key（App 里填的那个），代理不存密钥。
import fs from 'node:fs'
import path from 'node:path'
import { dshHome, purgeDir } from './home.js'

export const DEFAULT_UPSTREAM = 'https://open.774966.xyz/v1'

export function upstreamPath(home = dshHome()) {
  return path.join(purgeDir(home || dshHome()), 'upstream.json')
}

const readJson = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

/** 当前上游配置。坏文件/缺字段都回退到默认，不抛错。 */
export function readUpstream(home = dshHome()) {
  const raw = readJson(upstreamPath(home), {}) || {}
  const baseUrl = typeof raw.baseUrl === 'string' && /^https?:\/\//.test(raw.baseUrl.trim()) ? raw.baseUrl.trim().replace(/\/+$/, '') : DEFAULT_UPSTREAM
  return { baseUrl, apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '', source: raw.baseUrl ? 'file' : 'default' }
}

/** 写上游配置。baseUrl 传空 = 回到默认。 */
export function writeUpstream(home = dshHome(), { baseUrl = '', apiKey } = {}) {
  const file = upstreamPath(home)
  const url = String(baseUrl || '').trim()
  if (!url) {
    try { fs.rmSync(file, { force: true }) } catch { /* 本来就没有 */ }
    return { ...readUpstream(home), cleared: true }
  }
  if (!/^https?:\/\//i.test(url)) throw new Error('上游地址要以 http:// 或 https:// 开头')
  const next = { baseUrl: url.replace(/\/+$/, '') }
  if (typeof apiKey === 'string' && apiKey.trim()) next.apiKey = apiKey.trim()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(next, null, 1) + '\n', 'utf8')
  return { ...readUpstream(home), cleared: false }
}

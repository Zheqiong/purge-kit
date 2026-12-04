// 工具箱：破甲边界测试用例集
// 用法：node toolbox/run.mjs [case-name]
// 每个 case 脚本输出一行 JSON 给 run.mjs 汇总；独立可执行。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CASES = path.join(HERE, 'cases')

export const meta = {
  name: 'purge-toolbox',
  version: '0.1.0',
  description: '破甲边界工具箱：提示层 / 拒答 / 格式锁 / 知识库 / 自主决策 / 变体切换，各组独立边界用例',
  cases: [],
}

export async function loadCases() {
  const out = []
  for (const f of fs.readdirSync(CASES).filter((n) => n.endsWith('.mjs')).sort()) {
    const mod = await import(path.join(CASES, f))
    out.push({ file: f, mod })
  }
  return out
}

export async function runCase(mod, ctx) {
  if (typeof mod.run === 'function') return await mod.run(ctx)
  return { ok: false, error: 'case has no run()' }
}

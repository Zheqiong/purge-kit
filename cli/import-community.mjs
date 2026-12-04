#!/usr/bin/env node
/**
 * import-community —— 把社区版补丁表和本仓库的表对齐，并（可选）把能打的新条目并进来。
 *
 * 为什么要有这个脚本：
 * 本仓库的 57 条来自社区版 v1.6.93 的一次导出，之后社区版一路更新到 1.7.26，
 * 补丁表变成 74 条（拆成了 engine / prompt / stability / opt-in / new-tools 几个模块）。
 * 「上游更新了」不等于「我们该全收」：社区版里有一大批桌面专属补丁，手机上连目标包都没有；
 * 还有一些条目的 pattern 绑死在别的引擎版本上，本机一个字节都匹配不到。
 * 所以这里不生产补丁，只做判定——先 probe 本机引擎，再按「能不能打」分类：
 *
 *   merged       我们表里已有
 *   extra-applicable  社区有、我们没有，且本机文件在、能打（--write 会并入）
 *   extra-noTarget    社区有、我们没有，但本机没有目标包/目标文件（手机上永远用不到）
 *   legacy      我们表里有、社区已移除（可能是被新条目取代，留着手动核对）
 *
 * 用法：
 *   node cli/import-community.mjs                 # 只报告
 *   node cli/import-community.mjs --write          # 把 extra-applicable 并入 patches.json
 *   node cli/import-community.mjs --root <引擎包目录> --json
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { probe, tally, detectRoot } from '../patches/lib/core.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.dirname(HERE)
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const flag = (name) => process.argv.includes(`--${name}`)

const localFile = arg('patches', path.join(PKG, 'patches', 'patches.json'))
const communityFile = arg('community', path.join(PKG, 'patches', 'community-1.7.26.json'))

const readTable = (file) => {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  const list = Array.isArray(parsed) ? parsed : parsed.patches || []
  const meta = Array.isArray(parsed) ? {} : parsed.source || {}
  return { list, meta }
}

/** 这些状态说明「本机有这个文件，而且这条补丁对它有意义」。 */
const APPLICABLE = new Set(['applied', 'hit', 'partial'])

function classify(local, community, rows) {
  const localIds = new Set(local.map((p) => p.id))
  const communityIds = new Set(community.map((p) => p.id))
  const status = new Map(rows.map((r) => [r.id, r]))
  const merged = []
  const extraApplicable = []
  const extraNoTarget = []
  for (const patch of community) {
    if (localIds.has(patch.id)) merged.push(patch.id)
    else if (APPLICABLE.has(status.get(patch.id)?.status)) extraApplicable.push({ id: patch.id, name: patch.name, status: status.get(patch.id).status })
    else extraNoTarget.push({ id: patch.id, name: patch.name, status: status.get(patch.id)?.status || 'unknown' })
  }
  const legacy = local.filter((p) => !communityIds.has(p.id)).map((p) => ({ id: p.id, name: p.name }))
  return { merged, extraApplicable, extraNoTarget, legacy }
}

function main() {
  const { list: local, meta: localMeta } = readTable(localFile)
  const { list: community, meta: communityMeta } = readTable(communityFile)
  let root = ''
  try {
    root = detectRoot(arg('root', ''))
  } catch (error) {
    console.error(`✖ 找不到引擎包目录：${error?.message || error}`)
    process.exit(2)
  }
  const rows = probe(root, community)
  const result = classify(local, community, rows)
  const t = tally(rows)

  const report = {
    root,
    local: { count: local.length, version: localMeta.version || '' },
    community: { count: community.length, version: communityMeta.version || '', repo: communityMeta.repo || '' },
    probe: t,
    ...result,
  }

  if (flag('json')) {
    console.log(JSON.stringify(report, null, 1))
  } else {
    console.log(`引擎包：${root}`)
    console.log(`本地表 ${local.length} 条${localMeta.version ? `（来源 ${localMeta.version}）` : ''} · 社区表 ${community.length} 条${communityMeta.version ? `（${communityMeta.version}）` : ''}`)
    console.log(`本机 probe：applied ${t.applied} · 待打 ${t.applyable} · 部分 ${t.partial} · 对不上 ${t.miss} · 无目标 ${t.no_pkg + (t.no_file || 0)}`)
    console.log(`\n已覆盖 ${result.merged.length} 条`)
    console.log(`可并入 ${result.extraApplicable.length} 条：${result.extraApplicable.map((p) => `${p.id} ${p.name}(${p.status})`).join('、') || '（无）'}`)
    console.log(`手机无目标 ${result.extraNoTarget.length} 条（桌面/预设专属，手机上永远打不到）`)
    console.log(`本地独有 ${result.legacy.length} 条（社区已移除，需要人工核对是否被新条目取代）：${result.legacy.map((p) => `${p.id} ${p.name}`).join('、') || '（无）'}`)
  }

  if (flag('write')) {
    if (!result.extraApplicable.length) {
      console.log('\n没有可并入的条目，表未改动。')
      return
    }
    const byId = new Map(community.map((p) => [p.id, p]))
    // 只并「本机能打」的：无目标的并进来只会在每次自检里多一行 no_pkg，纯噪音
    const added = result.extraApplicable.map((p) => ({
      ...byId.get(p.id),
      source: `community ${communityMeta.version || ''}`.trim(),
    }))
    const next = [...local, ...added]
    fs.writeFileSync(localFile, `${JSON.stringify(next, null, 1)}\n`)
    console.log(`\n已并入 ${added.length} 条 → ${localFile}`)
    console.log('记得重新派生文本层规则：npm run gen:text')
  }
}

main()

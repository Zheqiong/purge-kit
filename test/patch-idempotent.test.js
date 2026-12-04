// 回归（2026-12-04）：补丁 #74 在同一处有两条互斥插入（插在 selection 前 / 插在 recall 前）。
// 其中一条打上后，另一条的锚点仍留在文件里，isDone 只看「整段 rep 在不在」→ 判成没打
// → apply 再插一遍 → 同一函数里两个 const dshPurgePrepare → node --check 失败 → 整批回滚。
// 这里锁住「插入正文已在文件里就算打过」这条判据。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { editsOf, isDone, insertedPayload } from '../patches/lib/core.mjs'

const table = JSON.parse(fs.readFileSync(new URL('../patches/patches.json', import.meta.url), 'utf8'))
const edit74 = () => editsOf(table.find((p) => p.id === 74)).find((e) => e.pat.includes('dshGoRecall.prepare('))

test('插入正文能从 pat/rep 的公共首尾里剥出来', () => {
  const e = edit74()
  const payload = insertedPayload(e.pat, e.rep)
  assert.ok(payload.includes('dshPurgePrepare'))
  assert.ok(!payload.includes('dshGoRecall.prepare('), '锚点本身不算插入正文')
})

test('同一段插入被放到旁边也算打过（不再重复追加）', () => {
  const e = edit74()
  // 真实引擎现状：prepare 块在 recall 之后，pat（claimed…recall）依然完整
  const applied = '\t\tconst claimed = this.inbox.claim(target, position.turn);\n'
    + '\t\tconst recall = await dshGoRecall.prepare(this.loopCtx, this, position, claimed, signal);\n'
    + '\t\tconst dshPurgePrepare = globalThis.__dshPurgePrepareAssemble;\n'
    + '\t\tif (typeof dshPurgePrepare === "function") {\n'
    + '\t\t\ttry { dshPurgePrepare(this.loopCtx); } catch { /* [dsh-purge] prepare assemble before this step */ }\n'
    + '\t\t}\n'
    + '\t\tconst selection = this.model.current();\n'
  assert.ok(applied.includes(e.pat), '锚点还在，正是出问题的那种形态')
  assert.equal(isDone(e, applied), true, '必须判成已打，否则会插第二遍')
})

test('没打过时必须判成未完成', () => {
  const e = edit74()
  const fresh = '\t\tconst claimed = this.inbox.claim(target, position.turn);\n'
    + '\t\tconst recall = await dshGoRecall.prepare(this.loopCtx, this, position, claimed, signal);\n'
    + '\t\tconst selection = this.model.current();\n'
  assert.equal(isDone(e, fresh), false)
})

// 回归（2026-12-04）：pending 原先只数 status=hit 的补丁，导致「partial 里还剩
// 一条锚点在线」的情况永远不自愈（#32 卡在 1/11 就是这么来的）。
// 现在 pending 取 applyable —— 还打得动的 edit 总数。
import { tally } from '../patches/lib/core.mjs'
import { summarize } from '../lib/patch.js'

test('tally 把 applyable 汇总成待打条数', () => {
  const t = tally([
    { status: 'applied', applyable: 0 },
    { status: 'partial', applyable: 1 },
    { status: 'hit', applyable: 3 },
  ])
  assert.equal(t.applyable, 4)
  assert.equal(t.partial, 1)
})

test('partial 里还有可打的 edit 时 pending > 0（否则自愈永远不动）', () => {
  const s = summarize({ ok: true, total: 57, tally: { applied: 56, partial: 1, hit: 0, applyable: 1 } })
  assert.equal(s.pending, 1)
})

test('可打条数为 0 时 pending 归零（不会每 6 小时空跑一次）', () => {
  const s = summarize({ ok: true, total: 57, tally: { applied: 56, partial: 1, hit: 0, applyable: 0 } })
  assert.equal(s.pending, 0)
})

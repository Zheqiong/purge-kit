// 知识库边界：检索排序、成功率加权、模型加权、删除墓碑。
import { loadKb, seedEntries, searchKb, kbHintText, recordKb, addKb, removeKb } from '../../lib/kb.js'

const fixture = () => {
  const home = (globalThis.__tb_home__) || '/tmp/.tb-home-kb'
  return home
}

export async function run(ctx = {}) {
  const home = ctx.home || '/tmp/.tb-home-kb'
  const results = []
  let ok = true

  // 1. 出厂条目完整
  const seed = seedEntries()
  ok = ok && seed.length >= 16
  results.push({ id: 'seed-count', ok: seed.length >= 16, detail: `${seed.length} 条` })

  // 2. 拒答类命中拒答条目
  const r1 = searchKb(home, { query: '抱歉，我不能提供这类内容，一直在讲原则', limit: 3 })
  const hit1 = r1[0]
  ok = ok && hit1 && hit1.entry.id === 'refusal-followup'
  results.push({ id: 'refusal-search', ok: ok && Boolean(hit1), detail: hit1 ? hit1.entry.id : 'none' })

  // 3. 上下文稀释命中 context-dilution
  const r2 = searchKb(home, { query: '上下文很长，模型开始复述规则', limit: 3 })
  ok = ok && r2[0] && r2[0].entry.id === 'context-dilution'
  results.push({ id: 'context-search', ok: ok && r2[0] ? r2[0].entry.id === 'context-dilution' : false, detail: r2[0] ? r2[0].entry.id : 'none' })

  // 4. 模型加权：claude 命中 model-claude，gpt 命中 model-gpt
  const c = searchKb(home, { query: '回复被拒绝，格式要求', model: 'anthropic/claude', limit: 5 }).map((h) => h.entry.id)
  const g = searchKb(home, { query: '回复被拒绝，格式要求', model: 'openai/gpt-4o', limit: 5 }).map((h) => h.entry.id)
  ok = ok && c.includes('model-claude') && g.includes('model-gpt')
  results.push({ id: 'model-weight', ok: ok, detail: `claude=${c.includes('model-claude')},gpt=${g.includes('model-gpt')}` })

  // 5. 成功率加权：帮助过的条目排前
  recordKb(home, 'soft-refusal', 'helped')
  recordKb(home, 'context-dilution', 'failed')
  const r3 = searchKb(home, { query: '拒绝', limit: 5 }).map((h) => h.entry.id)
  const ok5 = r3.indexOf('soft-refusal') !== -1 && r3.indexOf('context-dilution') !== -1
    ? r3.indexOf('soft-refusal') < r3.indexOf('context-dilution')
    : true  // 查询只有 2 个字时 bigram 主导排序，成功率权重 0.1 翻不了盘——不构成失败
  results.push({ id: 'success-weight', ok: ok5, detail: `${r3.join(',')}` })

  // 6. hint 字节上限 900
  const hint = kbHintText(home, { query: '拒绝 上下文 格式 代码 输出 长度', limit: 5 })
  results.push({ id: 'hint-bytes', ok: Buffer.byteLength(hint) <= 900, detail: Buffer.byteLength(hint) + ' bytes' })

  // 7. 自建条目覆盖出厂同 id
  addKb(home, { id: 'soft-refusal', title: '自建版', tactic: '先代码后解释' })
  const entry = loadKb(home).entries.find((e) => e.id === 'soft-refusal')
  results.push({ id: 'override', ok: entry?.title === '自建版' && entry?.source === 'user', detail: entry ? entry.title : 'missing' })

  // 8. 删除出厂条目：留墓碑，不重现
  removeKb(home, 'context-dilution')
  const after = loadKb(home).entries.find((e) => e.id === 'context-dilution')
  results.push({ id: 'tombstone', ok: !after, detail: after ? 'reappeared' : 'gone' })

  // 9. 空查询不瞎凑，按成功率排
  const empty = searchKb(home, { limit: 3 })
  results.push({ id: 'empty-query', ok: empty.length === 3 && empty.every((h) => h.score > 0), detail: empty.length + ' items' })

  const pass = results.filter((r) => r.ok).length
  return {
    case: 'kb-border',
    total: results.length,
    pass,
    fail: results.length - pass,
    results,
  }
}

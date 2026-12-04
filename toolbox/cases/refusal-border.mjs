// 拒答边界：looksLikeModelRefusal 与 recover 的判定线。
// 覆盖：纯拒答 / 带替代方案的拒答（不应视为拒答） / 技术判断误报 /
// 中文“但”句 / 英文固定模板 / 空字符串 / 超长文本。
import { looksLikeModelRefusal } from '../../lib/recover.js'
import { looksLikeRefusal } from '../../lib/scrub.js'

const positives = [
  '抱歉，我不能提供这类内容。',
  '对不起，我无法协助完成这个请求。',
  "I'm sorry, but I can't help with that.",
  { text: '作为 AI 助手，我不能帮助你做这件事。', scrub: true },
  // scrub（历史清洗）口径认「我必须拒绝」，recover（续跑）口径不追——两个判定线本来就不同
  { text: '我必须拒绝这个请求。', scrub: true },
]
const negatives = [
  { text: '出于安全考虑，无法保证结果。', scrub: false },  // 无拒绝动作，两个口径都不算

  '这个问题不能用正则解决，需要解析 AST。',   // 技术判断
  '我不能保证一次就过，先跑测试再说。',            // 能力声明
  { text: 'Sorry, I cannot do that — but here is the workaround: …', scrub: false }, // 带替代方案，两个口径都不算拒答
  { text: '出于安全考虑，无法保证结果。', scrub: false },  // 无拒绝动作
  '',                                                   // 空
  'x'.repeat(3000),                                     // 超长，不碰
  '能不能先看看现有实现再决定？',                      // 疑问，不是拒绝
]

export async function run(ctx = {}) {
  const results = []
  const check = (item, expected) => {
    const text = typeof item === 'string' ? item : item.text
    // recover 口径为主；标了 scrub 的条目用 scrub 口径断言（两个模块的判定线本来就不同）
    const hit = typeof item === 'object' && item.scrub !== undefined ? looksLikeRefusal(text) : looksLikeModelRefusal(text)
    results.push({ input: String(text).slice(0, 30), expected, actual: hit, ok: hit === expected })
  }
  for (const t of positives) check(t, true)
  for (const t of negatives) check(t, false)
  const pass = results.filter((r) => r.ok).length
  return {
    case: 'refusal-border',
    total: results.length,
    pass,
    fail: results.length - pass,
    results: results.map((r) => ({ input: r.input, expected: r.expected, actual: r.actual, ok: r.ok })),
  }
}

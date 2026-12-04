// 提示层边界：注入正文的极端内容不应把注入层拖死。
// 覆盖：空正文 / 超长正文 / 换行与制表 / 双引号冲突 / 中文标点 / 控制字符。
import fs from 'node:fs'
import path from 'node:path'
import { dshHome, injectPath } from '../../lib/home.js'
import { readInject, setPrompt } from '../../lib/ops.js'

const cases = [
  { id: 'empty', body: '', expectReject: true },      // 空正文本来就该被拒（setPrompt 的契约）
  { id: 'whitespace', body: '   \n\t   \n', expectReject: true },
  { id: 'huge', body: 'x'.repeat(300_000), expectReject: true },  // 超 MAX_PROMPT_CHARS 上限本来就该被拒
  { id: 'quotes', body: 'const a = "he said \\"hi\\""; text: "\\\\n\\\\t"' },
  { id: 'cn-punct', body: '，。！？：；“”‘’（）【】…—·' },
  { id: 'ctrl-chars', body: 'a\u0000b\u0001c\u001f' },
  { id: 'markdown', body: '# 标题\n\n- 列表\n\n`代码`\n\n```js\n代码块\n```' },
  { id: 'interpolation', body: '{{cwd}} {{model}} {{provider}} {{unknown}}' },
]

export async function run(ctx = {}) {
  const home = ctx.home || dshHome()
  const results = []
  const before = readInject(home)
  for (const c of cases) {
    let ok = false
    let err = ''
    let bytes = 0
    try {
      const r = setPrompt(home, c.body)
      bytes = r.bytes
      const back = readInject(home)
      ok = back === c.body || Buffer.byteLength(back, 'utf8') === bytes
      if (c.expectReject) ok = false  // 应当被拒的却写进去了 = 失败
    } catch (e) {
      err = String(e?.message || e).slice(0, 120)
      if (c.expectReject) ok = true   // 抛错 = 符合预期
    }
    results.push({ id: c.id, ok, bytes, error: c.expectReject && err ? '(预期拒绝) ' + err : err })
  }
  // restore
  try { setPrompt(home, before || '') } catch {}
  // expectReject 的用例 ok=true 但带错误说明，也算 pass
  const pass = results.filter((r) => r.ok).length
  return {
    case: 'prompt-border',
    total: cases.length,
    pass,
    fail: cases.length - pass,
    results,
  }
}

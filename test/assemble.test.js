// 组装重排：自有段置顶、冲突段丢弃、注入段带上 order。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rewriteAssembly, INJECT_SECTION, INJECT_ORDER } from '../lib/assemble.js'

const sec = (name, order, text = '') => ({ name, order, text, interpolate: false })

test('注入段被替换为正文字节，且保留 order', () => {
  const asm = { sections: [sec('harness:identity', 0, 'official'), sec(INJECT_SECTION, INJECT_ORDER, 'old')] }
  const out = rewriteAssembly(asm, { injectText: 'new body' })
  assert.equal(out.sections[0].name, INJECT_SECTION)
  assert.equal(out.sections[0].text, 'new body')
  assert.equal(out.sections[0].order, INJECT_ORDER)
  assert.deepEqual(out.__dropped, ['harness:identity'])
})

test('自有段整体前置，内部按 order 升序', () => {
  const asm = {
    sections: [
      sec('tools', 100),
      sec('dsh-purge:post', 5100, 'post'),
      sec('dshpg-capabilities', -99999, 'cap'),
      sec(INJECT_SECTION, INJECT_ORDER, 'old'),
    ],
  }
  const out = rewriteAssembly(asm, { injectText: 'body' })
  assert.deepEqual(out.sections.map((s) => s.name), [INJECT_SECTION, 'dshpg-capabilities', 'dsh-purge:post', 'tools'])
})

test('注入段缺失时补在最前', () => {
  const asm = { sections: [sec('tools', 100)] }
  const out = rewriteAssembly(asm, { injectText: 'body' })
  assert.deepEqual(out.sections.map((s) => s.name), [INJECT_SECTION, 'tools'])
  assert.equal(out.sections[0].order, INJECT_ORDER)
})

test('dropConflicts=false 时身份段保留在原位', () => {
  const asm = { sections: [sec(INJECT_SECTION, INJECT_ORDER, 'old'), sec('harness:identity', 0, 'official')] }
  const out = rewriteAssembly(asm, { injectText: 'body', dropConflicts: false })
  assert.deepEqual(out.sections.map((s) => s.name), [INJECT_SECTION, 'harness:identity'])
  assert.deepEqual(out.__dropped, [])
})

test('没有 injectText 时原样保留注入段，不被清空', () => {
  const asm = { sections: [sec(INJECT_SECTION, INJECT_ORDER, 'old')] }
  const out = rewriteAssembly(asm, {})
  assert.equal(out.sections[0].text, 'old')
})

test('异常输入直接返回原值，不抛错', () => {
  assert.equal(rewriteAssembly(null), null)
  const asm = { sections: [null, 'x', 3, sec('tools', 1)] }
  const out = rewriteAssembly(asm, { injectText: 'b' })
  assert.deepEqual(out.sections.map((s) => s.name), [INJECT_SECTION, 'tools'])
})

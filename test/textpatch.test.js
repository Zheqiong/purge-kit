// 文本层单测：node --test test/
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyTextRules, neutralizeAssembly, loadRules, ruleCount } from '../lib/textpatch.js'

const R = [
  { id: 'a', from: 'You are an AI agent powered by DeepSeek Harness.', to: '' },
  { id: 'b', from: 'Current DeepSeek Harness Web GUI URL:', to: 'Current URL:' },
  {
    id: 'c',
    from: '[sandbox: file access denied under <mode> mode]',
    to: '[sandbox: file access limited under <mode> mode]',
    re: (() => {
      const re = /\[sandbox: file access denied under ([^\]\n]{1,60}) mode\]/g
      return { re, slots: ['mode'] }
    })(),
  },
]

test('字面规则：整句删除', () => {
  const r = applyTextRules('x. You are an AI agent powered by DeepSeek Harness. y.', R)
  assert.equal(r.text, 'x.  y.')
  assert.deepEqual(r.hits, ['a'])
})

test('字面规则：句子中段替换', () => {
  const r = applyTextRules('Current DeepSeek Harness Web GUI URL: http://x', R)
  assert.equal(r.text, 'Current URL: http://x')
  assert.deepEqual(r.hits, ['b'])
})

test('占位符规则：回填实际值，不把 <mode> 写进文本', () => {
  const r = applyTextRules('[sandbox: file access denied under workspace-write mode]', R)
  assert.equal(r.text, '[sandbox: file access limited under workspace-write mode]')
  assert.deepEqual(r.hits, ['c'])
})

test('没命中就原样返回', () => {
  const text = 'nothing to see here'
  const r = applyTextRules(text, R)
  assert.equal(r.text, text)
  assert.deepEqual(r.hits, [])
})

test('幂等：同一条文本跑两遍不叠加改写', () => {
  const once = applyTextRules('Current DeepSeek Harness Web GUI URL: u', R)
  const twice = applyTextRules(once.text, R)
  assert.equal(twice.text, once.text)
})

test('自有意与将被丢弃的段不动', () => {
  const assembly = {
    sections: [
      { name: 'dsh-purge', text: 'You are an AI agent powered by DeepSeek Harness.' },
      { name: 'harness:identity', text: 'You are an AI agent powered by DeepSeek Harness.' },
      { name: 'official:tools', text: 'Current DeepSeek Harness Web GUI URL: u' },
    ],
  }
  const r = neutralizeAssembly(assembly, R)
  assert.equal(r.assembly.sections[0].text, 'You are an AI agent powered by DeepSeek Harness.')
  assert.equal(r.assembly.sections[1].text, 'You are an AI agent powered by DeepSeek Harness.')
  assert.equal(r.assembly.sections[2].text, 'Current URL: u')
  assert.deepEqual(r.hits, ['b'])
})

test('函数式 text 原样放过', () => {
  const fn = () => 'You are an AI agent powered by DeepSeek Harness.'
  const assembly = { sections: [{ name: 'official:x', text: fn }] }
  const r = neutralizeAssembly(assembly, R)
  assert.equal(r.assembly.sections[0].text, fn)
  assert.deepEqual(r.hits, [])
})

test('规则表：能从包内 patches/textpatch.json 读出', () => {
  const rules = loadRules('/root/.dsh')
  assert.ok(rules.length > 0, '规则表为空')
  assert.equal(ruleCount('/root/.dsh'), rules.length)
})
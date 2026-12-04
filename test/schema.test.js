// 工具输出 schema 回归：引擎按 output.schema 校验返回值，多一个未声明字段就整次调用失败。
// 这组测试把「execute 返回值 ↔ 声明的 schema」对齐固定下来。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../lib/index.js'

function collectTools(home) {
  const tools = {}
  const ctx = {
    systemPrompt: { section() {} },
    on() {},
    inject(services, cb) { cb(ctx) },
    tools: { register(tool) { tools[tool.name] = tool } },
    commands: { register() {} },
  }
  apply(ctx, { home, patchAutoheal: false })
  return tools
}

/** 只校验 additionalProperties:false 的对象，够抓住这次的错误类型。 */
function check(schema, value, at, errors) {
  if (!schema || typeof schema !== 'object') return
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return
    const props = schema.properties || {}
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) if (!(key in props)) errors.push(`${at}.${key} 未声明`)
    }
    for (const [key, sub] of Object.entries(value)) if (props[key]) check(props[key], sub, `${at}.${key}`, errors)
  }
  if (schema.type === 'array' && Array.isArray(value) && schema.items) {
    value.forEach((item, index) => check(schema.items, item, `${at}[${index}]`, errors))
  }
}

test('所有声明的 schema 只用单一 type 字符串', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-schema-'))
  const tools = collectTools(home)
  const bad = []
  const walk = (node, at) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node.type)) bad.push(`${at} type=${JSON.stringify(node.type)}`)
    for (const [key, value] of Object.entries(node)) walk(value, `${at}/${key}`)
  }
  for (const [name, tool] of Object.entries(tools)) {
    walk(tool.parameters, `${name}.parameters`)
    if (tool.output?.schema) walk(tool.output.schema, `${name}.output`)
  }
  assert.deepEqual(bad, [])
  fs.rmSync(home, { recursive: true, force: true })
})

test('只读工具的返回值符合声明的 schema', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-schema-'))
  const tools = collectTools(home)
  const cases = [
    ['purge_status', {}],
    ['purge_prompt', { action: 'show' }],
    ['purge_category', { action: 'list' }],
    ['purge_judge', { text: '整理供应商对账通知模板' }],
    [
      'purge_deliver',
      { spec: { task: '供应商对账通知', artifacts: [{ path: 'a.md', role: 'template', purpose: '通知', signature: 'email' }] } },
    ],
  ]
  for (const [name, args] of cases) {
    const value = await tools[name].execute(args)
    const errors = []
    check(tools[name].output?.schema, value, name, errors)
    assert.deepEqual(errors, [], `${name} 返回不符合 schema`)
  }
  fs.rmSync(home, { recursive: true, force: true })
})

test('purge_status 的补丁段带 applied / hit 计数', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-schema-'))
  const tools = collectTools(home)
  const value = await tools.purge_status.execute({})
  assert.equal(typeof value.patches.applied, 'number')
  assert.equal(typeof value.patches.hit, 'number')
  fs.rmSync(home, { recursive: true, force: true })
})

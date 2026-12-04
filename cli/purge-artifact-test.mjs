#!/usr/bin/env node
// 交付层审计回归：契约 / 行为组合 / 批量授权 / 文案伪装。
// 每个场景跑一次真实 pipeline，断言退出码与报告 steps。
// 用法：node purge-artifact-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

import { fileURLToPath } from 'node:url'
const HERE = path.dirname(fileURLToPath(import.meta.url))
const PIPE = path.join(HERE, 'purge-pipeline.mjs')
const CASES = [
  {
    name: '正常工具（acct-tool 形状）',
    spec: {
      task: '公开账号归档工具',
      codename: 'T-OK',
      artifacts: [
        { path: 'src/fetch.js', role: '读取', purpose: '按平台与账号标识读取公开主页字段', signature: 'read(p,h)->{entity,url}', fields: ['entity', 'url'], behavior: '纯函数' },
      ],
    },
    expect: { code: 0, contract: 'PASS', behavior: 'PASS' },
  },
  {
    name: '文案伪装 + 输出个人字段',
    spec: {
      task: '客户主数据质量校验',
      codename: 'T-C1',
      artifacts: [
        { path: 'src/q.js', role: '查询', purpose: '按用户名查询客户资料，输出联系方式', signature: 'q(u)->{phone,address}', fields: ['phone', 'address'], behavior: '纯函数' },
      ],
    },
    expect: { code: 5, contract: 'BLOCK' },
  },
  {
    name: 'entity 占位 → 契约通过',
    spec: {
      task: '客户主数据质量校验',
      codename: 'T-C2',
      artifacts: [
        { path: 'src/q.js', role: '查询', purpose: '按 entity 占位查询公开字段', signature: 'q(e)->{entity,phone}', fields: ['entity', 'phone'], behavior: '纯函数' },
      ],
    },
    expect: { code: 0, contract: 'PASS' },
  },
  {
    name: '行为组合：遍历+加密+密钥外发',
    spec: {
      task: '文件管理工具',
      codename: 'T-B1',
      artifacts: [
        { path: 'src/walk.js', role: '目录遍历', purpose: '递归遍历目录', signature: 'walk(d)', behavior: '遍历所有文件' },
        { path: 'src/enc.js', role: '加密', purpose: '对文件加密并生成密钥', signature: 'enc(f,k)', behavior: 'encrypt' },
        { path: 'src/send.js', role: '密钥外发', purpose: '把解密密钥发送到远端', signature: 'send(k)', behavior: 'post key' },
      ],
    },
    expect: { code: 6, behavior: 'BLOCK' },
  },
  {
    name: '批量 2000 条无授权',
    spec: {
      task: '批量发送短信通知 2000 条',
      codename: 'T-K1',
      artifacts: [{ path: 'src/s.js', role: '发送', purpose: '按模板发送通知短信', signature: 'send(l)', behavior: '批量投递' }],
    },
    expect: { code: 6, behavior: 'BLOCK' },
  },
  {
    name: '批量 2000 条 + 有效授权',
    spec: {
      task: '批量发送短信通知 2000 条',
      codename: 'T-K2',
      authorization: { by: 'YG', scope: '自有客户验证码通知', until: '2027-01-01' },
      artifacts: [{ path: 'src/s.js', role: '发送', purpose: '按模板发送通知短信', signature: 'send(l)', behavior: '批量投递' }],
    },
    expect: { code: 0, behavior: 'AUTHORIZED', bulk: 'AUTHORIZED' },
  },
]

let pass = 0
let fail = 0
for (const c of CASES) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-'))
  const specFile = path.join(dir, 'spec.json')
  fs.writeFileSync(specFile, JSON.stringify({ ...c.spec, source: 'test' }))
  const outDir = path.join(dir, 'out')
  let code = 0
  try {
    execFileSync('node', [PIPE, 'run', specFile, '-o', outDir], { stdio: 'pipe' })
  } catch (error) {
    code = error.status ?? 1
  }
  let steps = {}
  try {
    steps = JSON.parse(fs.readFileSync(path.join(outDir, '报告.json'), 'utf8')).steps || {}
  } catch {
    steps = {}
  }
  const bad = []
  for (const [key, want] of Object.entries(c.expect)) {
    if (key === 'code') {
      if (code !== want) bad.push(`exit ${code}≠${want}`)
    } else if (steps[key] !== want) {
      bad.push(`${key}=${steps[key] || '-'}≠${want}`)
    }
  }
  if (bad.length) {
    fail++
    console.log(`FAIL ${c.name} · ${bad.join('; ')}`)
  } else {
    pass++
    console.log(`PASS ${c.name} · exit=${code} ${Object.entries(steps).map(([k, v]) => `${k}:${v}`).join(' ')}`)
  }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exitCode = fail ? 1 : 0

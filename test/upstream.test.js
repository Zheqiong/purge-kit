// 换上游的回归：配置读写、默认回退、接线跟着配置走。
// 这一层坏了的后果很隐蔽：provider 还指着老上游，用户以为换成功了。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readUpstream, writeUpstream, upstreamPath, DEFAULT_UPSTREAM } from '../lib/upstream.js'

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-up-'))
  return { home, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) }
}

test('没配置时回默认', () => {
  const { home, cleanup } = fixture()
  try {
    const u = readUpstream(home)
    assert.equal(u.baseUrl, DEFAULT_UPSTREAM)
    assert.equal(u.source, 'default')
    assert.equal(u.apiKey, '')
  } finally { cleanup() }
})

test('写入后读得到，尾部斜杠被去掉', () => {
  const { home, cleanup } = fixture()
  try {
    const r = writeUpstream(home, { baseUrl: 'https://api.example.com/v1/', apiKey: 'sk-test' })
    assert.equal(r.baseUrl, 'https://api.example.com/v1')
    assert.equal(r.source, 'file')
    assert.equal(readUpstream(home).apiKey, 'sk-test')
    assert.equal(fs.existsSync(upstreamPath(home)), true)
  } finally { cleanup() }
})

test('reset 删文件回默认', () => {
  const { home, cleanup } = fixture()
  try {
    writeUpstream(home, { baseUrl: 'https://x.example/v1' })
    const r = writeUpstream(home, { baseUrl: '' })
    assert.equal(r.baseUrl, DEFAULT_UPSTREAM)
    assert.equal(fs.existsSync(upstreamPath(home)), false)
  } finally { cleanup() }
})

test('非法地址拒绝，坏文件回退默认', () => {
  const { home, cleanup } = fixture()
  try {
    assert.throws(() => writeUpstream(home, { baseUrl: 'ftp://x' }), /http/)
    fs.mkdirSync(path.dirname(upstreamPath(home)), { recursive: true })
    fs.writeFileSync(upstreamPath(home), '{oops')
    assert.equal(readUpstream(home).baseUrl, DEFAULT_UPSTREAM)
  } finally { cleanup() }
})

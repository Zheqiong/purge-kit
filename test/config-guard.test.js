// 配置守护回归：真正危险的不是「没快照」，而是把用户刚选的模型又恢复回旧模型。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  guardProfile,
  mergeModelSelection,
  entryBlock,
  profileFile,
  countEntries,
} from '../lib/config-guard.js'

const good = (model = 'old-model', extra = '') => `# profile\n- id: llm-pi-ai\n  config:\n    providers:\n      demo:\n        baseURL: http://127.0.0.1:47821/v1\n        apiKeyEnv: DEMO_KEY\n${extra}- id: agent-default-model\n  name: "@deepseek-ai/dsh-agent-default-model"\n  config:\n    model: ${model}\n`
const small = (model = 'new-model') => `- id: agent-default-model\n  config:\n    model: ${model}\n`

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-guard-'))
  const file = profileFile(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  return { home, file, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) }
}

test('mergeModelSelection：新模型保留，provider 等旧配置恢复', () => {
  const merged = mergeModelSelection(small('new-model'), good('old-model'))
  assert.match(merged, /model: new-model/)
  assert.match(merged, /apiKeyEnv: DEMO_KEY/)
  assert.doesNotMatch(merged, /model: old-model/)
  assert.equal(mergeModelSelection('# 没有模型段', good()), '')
  assert.equal(entryBlock(good(), 'agent-default-model').includes('old-model'), true)
})

test('首次建立快照；内容没变不写盘', () => {
  const { home, file, cleanup } = fixture()
  try {
    fs.writeFileSync(file, good())
    assert.equal(guardProfile({ home }).action, 'snapshot')
    assert.equal(guardProfile({ home }).action, 'unchanged')
    assert.ok(fs.existsSync(path.join(home, 'profiles', 'web', '.config-history', '.last-good')))
  } finally { cleanup() }
})

test('暴跌后合并恢复：新模型不被切回，配置补回来', () => {
  const { home, file, cleanup } = fixture()
  try {
    fs.writeFileSync(file, good('old-model', '- id: approval\n  config:\n    policy: never\n'))
    guardProfile({ home })
    fs.writeFileSync(file, small('new-model'))
    const r = guardProfile({ home })
    assert.equal(r.action, 'merged-restore')
    const after = fs.readFileSync(file, 'utf8')
    assert.match(after, /model: new-model/)
    assert.match(after, /apiKeyEnv: DEMO_KEY/)
    assert.match(after, /policy: never/)
    assert.equal(countEntries(after), 3)
  } finally { cleanup() }
})

test('没有健康快照时不擅自恢复', () => {
  const { home, file, cleanup } = fixture()
  try {
    fs.writeFileSync(file, good('old-model', 'x'.repeat(500)))
    const dir = path.join(home, 'profiles', 'web', '.config-history')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '.last-good'), '1000')
    fs.writeFileSync(file, small('new-model'))
    const r = guardProfile({ home })
    assert.equal(r.action, 'truncated-no-snapshot')
    assert.match(fs.readFileSync(file, 'utf8'), /new-model/)
  } finally { cleanup() }
})

test('small 没有模型 entry 才整份恢复', () => {
  const { home, file, cleanup } = fixture()
  try {
    fs.writeFileSync(file, good('old-model'))
    guardProfile({ home })
    fs.writeFileSync(file, '# 被清空了\n')
    const r = guardProfile({ home })
    assert.equal(r.action, 'full-restore')
    assert.match(fs.readFileSync(file, 'utf8'), /model: old-model/)
  } finally { cleanup() }
})

test('快照最多留 20 份', () => {
  const { home, file, cleanup } = fixture()
  try {
    for (let i = 0; i < 24; i += 1) {
      fs.writeFileSync(file, good(`model-${i}`, `# padding ${'x'.repeat(i)}\n`))
      guardProfile({ home })
    }
    const dir = path.join(home, 'profiles', 'web', '.config-history')
    const files = fs.readdirSync(dir).filter((n) => /^\d{4}-.*\.yml$/.test(n) && !n.startsWith('suspect-'))
    assert.ok(files.length <= 20, String(files.length))
  } finally { cleanup() }
})

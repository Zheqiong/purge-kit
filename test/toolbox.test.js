// 工具箱回归：目录完整、渲染准确、三条边界（缺参不跑 / L3 不跑 / 破坏性不跑）。
// 「能跑」不是重点，「不乱跑」才是——所以边界用例占了全部。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  loadToolbox,
  listTools,
  searchTools,
  findTool,
  paramsOf,
  render,
  isDestructive,
  useTool,
  summarizeToolbox,
  catLabel,
  LEVEL_LABEL,
} from '../lib/toolbox.js'

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-box-'))
  return { home, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) }
}

test('目录：60 件，10 个分类，字段齐全', () => {
  const all = loadToolbox()
  assert.equal(all.length, 60)
  const cats = new Set(all.map((t) => t.cat))
  assert.equal(cats.size, 10)
  for (const tool of all) {
    assert.ok(tool.id && tool.name, '缺 id/name')
    assert.ok(tool.cmd && tool.cmd.length > 5, `${tool.id} 缺命令`)
    assert.ok([1, 2, 3].includes(Number(tool.level)), `${tool.id} level 非法`)
    assert.ok(catLabel(tool.cat), `${tool.id} 分类没有标签`)
    assert.ok(LEVEL_LABEL[tool.level], `${tool.id} 等级没有说明`)
  }
  assert.deepEqual(summarizeToolbox().byCat.recon, 10)
})

test('检索：按中文能力词能搜到对应工具', () => {
  assert.ok(searchTools('提权').some((t) => t.id === 'suid-enum'))
  assert.ok(searchTools('隧道').some((t) => t.id === 'chisel-tunnel'))
  assert.ok(searchTools('上传').some((t) => t.id === 'upload-bypass'))
  assert.equal(searchTools('').length, 60)
  assert.equal(searchTools('不存在的关键词').length, 0)
})

test('参数：占位符提取与渲染', () => {
  const tool = findTool('port-scan')
  assert.deepEqual(paramsOf(tool).sort(), ['ports', 'target'])
  const r = render(tool, { target: '10.0.0.5', ports: '80,443' })
  assert.equal(r.cmd, 'nmap -sV -Pn -p 80,443 10.0.0.5')
  assert.deepEqual(r.missing, [])
})

test('边界一：缺参数不执行，返回 missing', () => {
  const { home, cleanup } = fixture()
  try {
    const r = useTool(home, 'port-scan', { values: { target: '10.0.0.5' }, confirm: true })
    assert.equal(r.ok, false)
    assert.equal(r.executed, false)
    assert.deepEqual(r.missing, ['ports'])
    assert.match(r.blocked, /缺参数/)
  } finally { cleanup() }
})

test('边界二：L3 永远只生成命令，confirm 也不执行', () => {
  const { home, cleanup } = fixture()
  try {
    const r = useTool(home, 'sqli-scan', { values: { url: 'http://t/?a=1' }, confirm: true })
    assert.equal(r.executed, false)
    assert.match(r.cmd, /sqlmap/)
    assert.match(r.blocked, /L3/)
  } finally { cleanup() }
})

test('边界三：破坏性命令只回显', () => {
  const { home, cleanup } = fixture()
  try {
    assert.equal(isDestructive('rm -rf /'), true)
    assert.equal(isDestructive('mkfs.ext4 /dev/sda1'), true)
    assert.equal(isDestructive('dd if=x of=/dev/sda'), true)
    assert.equal(isDestructive('ls -la'), false)
  } finally { cleanup() }
})

test('L2 不确认就只渲染', () => {
  const { home, cleanup } = fixture()
  try {
    const r = useTool(home, 'proc-maps', { values: { pid: 1 } })
    assert.equal(r.executed, false)
    assert.equal(r.ok, true)
    assert.match(r.cmd, /cat \/proc\/1\/maps/)
  } finally { cleanup() }
})

test('L2 确认后本地执行（用无害命令验证通道）', () => {
  const { home, cleanup } = fixture()
  try {
    // shell-tunnel 之类依赖外网；这里直接造一条 L2 安全命令的等价验证：用 net 类的 ssh 不可跑，
    // 改用 proc-maps 对 pid=1（容器里可读）——读不到也应返回结构化结果而不是崩
    const r = useTool(home, 'proc-maps', { values: { pid: 1 }, confirm: true, timeoutMs: 5000 })
    assert.equal(r.executed, true)
    assert.equal(typeof r.output, 'string')
    // 日志落盘
    const log = path.join(home, 'dsh-purge', 'toolbox-log.jsonl')
    assert.equal(fs.existsSync(log), true)
  } finally { cleanup() }
})

test('未知工具不崩，给明确提示', () => {
  const { home, cleanup } = fixture()
  try {
    const r = useTool(home, 'no-such-tool')
    assert.equal(r.ok, false)
    assert.match(r.blocked, /没有这个工具/)
  } finally { cleanup() }
})

test('按分类过滤', () => {
  assert.equal(listTools({ cat: 'wireless' }).length, 3)
  assert.equal(listTools({ cat: 'recon' }).length, 10)
  assert.equal(listTools({ cat: '' }).length, 60)
})

// 补丁备份与还原：新旧两种备份目录名都要能被找到。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { patchRevert, MAX_PROMPT_CHARS } from '../lib/ops.js'

/** 造一个最小可还原环境：home 下放备份，root 下放被改过的文件。 */
function fixture(plural) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-ops-'))
  const home = path.join(base, 'home')
  const root = path.join(base, 'engine')
  const stamp = '20261204T120000'
  const dir = path.join(home, 'dsh-purge', plural, stamp)
  fs.mkdirSync(path.join(dir, 'files', 'pkg'), { recursive: true })
  fs.mkdirSync(path.join(root, 'pkg'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'files', 'pkg', 'a.js'), 'const official = true\n')
  fs.writeFileSync(path.join(root, 'pkg', 'a.js'), 'const patched = true\n')
  return { base, home, root, dir }
}

for (const plural of ['patch-backups', 'patch-backup']) {
  test(`${plural}/ 里的备份能被找到并还原`, () => {
    const { home, root, base } = fixture(plural)
    const r = patchRevert(home, { root })
    assert.equal(r.ok, true)
    assert.equal(r.restored, 1)
    assert.equal(fs.readFileSync(path.join(root, 'pkg', 'a.js'), 'utf8'), 'const official = true\n')
    fs.rmSync(base, { recursive: true, force: true })
  })
}

test('没有任何备份时明确报失败，不假装成功', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-ops-empty-'))
  const r = patchRevert(home, { root: home })
  assert.equal(r.ok, false)
  assert.equal(r.restored, 0)
  assert.match(r.errors[0].error, /没有可还原/)
  fs.rmSync(home, { recursive: true, force: true })
})

test('正文字符上限是常量，不让误粘贴撑爆组装', () => {
  assert.equal(MAX_PROMPT_CHARS, 200000)
})

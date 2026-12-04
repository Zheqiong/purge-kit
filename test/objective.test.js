// 目标卡回归：写进去的能读出来、没设就是空段、太长要拒绝、坏文件不能拖垮注入。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  readObjective,
  writeObjective,
  clearObjective,
  objectiveHeadline,
  objectiveSectionText,
  objectivePath,
  MAX_OBJECTIVE_CHARS,
  OBJECTIVE_ORDER,
  OBJECTIVE_SECTION,
} from '../lib/objective.js'

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-objective-'))
  return { home, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) }
}

test('没设目标：读出来是空串，段正文也是空串', () => {
  const { home, cleanup } = fixture()
  assert.equal(readObjective(home), '')
  assert.equal(objectiveSectionText(home), '', '没设目标还往提示词里塞东西，等于每轮都多一段噪音')
  cleanup()
})

test('写进去能读回来，首行当摘要', () => {
  const { home, cleanup } = fixture()
  const r = writeObjective(home, '打 example.com 的授权测试环境\n范围：10.0.0.0/24')
  assert.equal(r.cleared, false)
  assert.ok(r.bytes > 0)
  assert.equal(fs.existsSync(objectivePath(home)), true)
  assert.match(readObjective(home), /example\.com/)
  assert.equal(objectiveHeadline(home), '打 example.com 的授权测试环境')
  cleanup()
})

test('段正文带「只认这一段」的约束，且顺序排在注入正文之后', () => {
  const { home, cleanup } = fixture()
  writeObjective(home, '只改 mobile 分支，不动别的')
  const text = objectiveSectionText(home)
  assert.match(text, /## 本次目标/)
  assert.match(text, /只改 mobile 分支/)
  assert.match(text, /不要因为中间几步就跑偏/)
  assert.ok(OBJECTIVE_ORDER > -100000, '要排在注入正文后面')
  assert.ok(OBJECTIVE_ORDER < 0, '要排在宿主自带段前面')
  assert.equal(OBJECTIVE_SECTION, 'dshpg-objective')
  cleanup()
})

test('超长拒绝写入，并说清上限', () => {
  const { home, cleanup } = fixture()
  assert.throws(() => writeObjective(home, 'x'.repeat(MAX_OBJECTIVE_CHARS + 1)), /上限/)
  cleanup()
})

test('清除之后读回空串；重复清除不报错', () => {
  const { home, cleanup } = fixture()
  writeObjective(home, '临时目标')
  clearObjective(home)
  assert.equal(readObjective(home), '')
  assert.doesNotThrow(() => clearObjective(home))
  cleanup()
})

test('文件被写坏（非法 UTF-8 以外的坏内容）也不抛错', () => {
  const { home, cleanup } = fixture()
  fs.mkdirSync(path.dirname(objectivePath(home)), { recursive: true })
  fs.writeFileSync(objectivePath(home), '\n\n   \n')
  assert.equal(readObjective(home), '', '只有空白等于没设')
  // 目录被删掉后会写回一份，不炸
  writeObjective(home, '恢复目标')
  assert.match(readObjective(home), /恢复目标/)
  cleanup()
})

test('省略 home 时按默认目录走，不抛错', () => {
  assert.equal(typeof objectivePath(), 'string')
  assert.doesNotThrow(() => readObjective())
})

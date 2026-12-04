// 控制台回归：结论口径、按钮上限、视图降级。
// 这组防的是「数字对了、话不对」——面板说一切正常，下面那行却写着待打 3 条，
// 或者注入关着却给绿灯。所有判断都是纯函数，不碰引擎、不读盘。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  consoleVerdict,
  consoleMetrics,
  consoleButtons,
  consoleStrip,
  consoleView,
  hasComponent,
  PATCH_FLOOR,
} from '../lib/console.js'

const good = { enabled: true, bytes: 25128, categories: 11, patch: { ok: true, total: 57, applied: 57, pending: 0 } }

test('一切正常：绿灯 + 两个数字都出现在那一句里', () => {
  const v = consoleVerdict(good)
  assert.equal(v.tone, 'good')
  assert.equal(v.healthy, true)
  assert.match(v.summary, /24\.5 KB/)
  assert.match(v.summary, /57\/57/)
})

test('注入关着：红灯，并且指向「一键注入」', () => {
  const v = consoleVerdict({ ...good, enabled: false })
  assert.equal(v.tone, 'bad')
  assert.equal(v.hint, 'oneClick')
  assert.match(v.summary, /一键注入/)
})

test('正文为空排在补丁缺失前面：补丁再全也没用', () => {
  const v = consoleVerdict({ ...good, bytes: 0, patch: { ok: true, total: 57, applied: 3, pending: 2 } })
  assert.equal(v.tone, 'bad')
  assert.match(v.summary, /正文是空的/)
})

test('探针失败不能说「正常」，也不能显示 0/0', () => {
  const v = consoleVerdict({ ...good, patch: { ok: false, total: 0, applied: 0, pending: 0 } })
  assert.equal(v.tone, 'bad')
  assert.match(v.summary, /重读/)
  assert.equal(consoleMetrics({ ...good, patch: { ok: false, total: 0, applied: 0, pending: 0 } }).patchText, '—')
})

test('补丁被整包冲掉（低于下限）：红灯指向「补丁自愈」', () => {
  const v = consoleVerdict({ ...good, patch: { ok: true, total: 57, applied: PATCH_FLOOR - 1, pending: 0 } })
  assert.equal(v.tone, 'bad')
  assert.equal(v.hint, 'heal')
  assert.match(v.summary, /补丁被冲掉了/)
})

test('只剩待打：黄灯，条数写进那一句', () => {
  const v = consoleVerdict({ ...good, patch: { ok: true, total: 57, applied: 54, pending: 3 } })
  assert.equal(v.tone, 'warn')
  assert.match(v.summary, /3 条/)
})

test('分类层空了：黄灯提醒重建', () => {
  const v = consoleVerdict({ ...good, categories: 0 })
  assert.equal(v.tone, 'warn')
  assert.match(v.summary, /分类层是空的/)
})

test('三个数字跟着结论走：关掉注入时注入格变红', () => {
  const m = consoleMetrics({ ...good, enabled: false })
  assert.equal(m.injectTone, 'bad')
  assert.equal(m.patchTone, 'good')
  assert.equal(m.catText, '11 条')
  const held = consoleMetrics({ ...good, patch: { ok: true, total: 57, applied: 57, pending: 2 } })
  assert.equal(held.patchTone, 'warn')
})

test('按钮四个：开关那一个的字随状态换', () => {
  const on = consoleButtons({ enabled: true })
  const off = consoleButtons({ enabled: false })
  assert.equal(on.length, 4)
  assert.equal(off.length, 4)
  assert.equal(on[2].label, '关闭注入')
  assert.equal(off[2].label, '开启注入')
  assert.equal(on.filter((b) => b.style === 'primary').length, 1)
  assert.deepEqual(on.map((b) => b.action), ['refresh', 'oneClick', 'toggle', 'heal'])
})

test('状态条不超过 24 字，坏了给红', () => {
  const s = consoleStrip({ enabled: true, patch: { total: 57, applied: 57 } })
  assert.ok(s.text.length <= 24, s.text)
  assert.equal(s.tone, 'good')
  assert.equal(consoleStrip({ enabled: false, patch: { total: 57, applied: 57 } }).tone, 'bad')
  assert.equal(consoleStrip({ enabled: true, patch: { total: 57, applied: 0 } }).tone, 'bad')
})

test('视图：认 tabs 的宿主走 v2（结论 / 三格数字 / 四按钮 / 标签页）', () => {
  const v = consoleView({ components: ['tabs', 'grid', 'steps'] })
  assert.equal(v.v, 2)
  assert.equal(v.type, 'stack')
  const types = v.children.map((c) => c.type)
  assert.deepEqual(types, ['callout', 'grid', 'text', 'actions', 'tabs'])
  const tabs = v.children[4]
  assert.deepEqual(tabs.items.map((i) => i.label), ['分层', '明细', '运行时', '门禁'])
  // 明细页里要有面板跳转入口（知识库/工具箱/注入明细）
  const detail = tabs.items.find((i) => i.label === '明细')
  const jump = detail.children.find((c) => c.type === 'actions' && c.items.some((x) => x.action === 'open-kb'))
  assert.ok(jump, '明细页缺少面板跳转按钮')
  assert.deepEqual(jump.items.map((i) => i.action), ['open-kb', 'open-box', 'open-inject'])
  // 按钮挂在数据上，标签才能跟着开关变
  assert.deepEqual(v.children[3].items, { $: 'data.buttons' })
})

test('视图：老宿主退回 v1，不出现它画不出来的组件', () => {
  const v = consoleView({ components: ['steps'] })
  assert.equal(v.v, undefined)
  const types = v.children.map((c) => c.type)
  assert.deepEqual(types, ['callout', 'row', 'text', 'actions', 'stack'])
  assert.ok(!JSON.stringify(v).includes('"tabs"'))
  // 明细仍然在，只是平铺
  assert.ok(JSON.stringify(v).includes('data.coreRows'))
})

test('能力判断：caps 缺 components 时一律按老宿主处理', () => {
  assert.equal(hasComponent(undefined, 'tabs'), false)
  assert.equal(hasComponent({}, 'tabs'), false)
  assert.equal(hasComponent({ components: ['tabs'] }, 'tabs'), true)
})

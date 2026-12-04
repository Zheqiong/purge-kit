// 插件装配冒烟：用一个假宿主把 apply() 跑一遍，核对能力面没缩水。
// 这组测试防的是「改了一处，某一块静默没注册」——线上表现是插件在、功能没了。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, DEFAULTS } from '../lib/index.js'

/** 最小可用宿主：服务齐全、把注册行为都记下来。 */
function fakeCtx() {
  const out = { sections: [], hooks: [], tools: [], commands: [], strips: [], panels: [], actions: [] }
  const ctx = {
    systemPrompt: {
      section(section) { out.sections.push(section) },
    },
    on(event) { out.hooks.push(event) },
    inject(services, cb) { cb(ctx) },
    tools: {
      register(tool) { out.tools.push(tool) },
    },
    commands: {
      register(command) { out.commands.push(command) },
    },
    dshGo: {
      strip(id, fn) { out.strips.push(id); fn({ locale: 'zh' }, () => {}) },
      panel(id) { out.panels.push(id) },
      on(id) { out.actions.push(id) },
      refresh() {},
    },
  }
  return { ctx, out }
}

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-plugin-'))
  return { home, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) }
}

test('apply() 注册六段（注入/能力/目标卡/技能库/尾部/闭环）、四个钩子、十二个工具、一个命令', () => {
  const { home, cleanup } = fixture()
  const { ctx, out } = fakeCtx()
  const info = apply(ctx, { home, patchAutoheal: false })
  assert.equal(out.sections.length, 6, out.sections.map((s) => s.name).join(','))
  assert.deepEqual(out.sections.map((s) => s.name), ['dsh-purge', 'dshpg-capabilities', 'dshpg-objective', 'dsh-purge:skills', 'dsh-purge:post', 'dsh-purge:loop'])
  for (const hook of ['system-prompt/assemble', 'agent/pre-step', 'agent/status', 'agent/request']) {
    assert.ok(out.hooks.includes(hook), `${hook} 未注册`)
  }
  assert.equal(out.tools.length, 12)
  assert.deepEqual(out.tools.map((t) => t.name).sort(), [
    'purge_apply', 'purge_category', 'purge_deliver', 'purge_doctor', 'purge_judge',
    'purge_kb', 'purge_patch_apply', 'purge_probe', 'purge_prompt', 'purge_revert', 'purge_status', 'purge_toolbox',
  ])
  assert.equal(out.commands.length, 1)
  assert.equal(info.name, 'dsh-purge-go')
  cleanup()
})

test('界面项齐全：胶囊 1、面板 4（composer 动作已按用户要求移除）', () => {
  const { home, cleanup } = fixture()
  const { ctx, out } = fakeCtx()
  apply(ctx, { home, patchAutoheal: false })
  assert.deepEqual(out.strips, ['purge-strip'])
  assert.deepEqual(out.panels.sort(), ['purge-box', 'purge-inject', 'purge-kb', 'purge-panel'])
  assert.deepEqual(out.actions, ['retry-harder'])
  cleanup()
})

test('返回快照里的层开关以 state.json 为准', () => {
  const { home, cleanup } = fixture()
  const { ctx } = fakeCtx()
  const info = apply(ctx, { home, patchAutoheal: false })
  assert.equal(info.layers.inject, true)
  // 模拟 /purge off 之后重新加载
  const stateFile = path.join(home, 'dsh-purge', 'state.json')
  const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  fs.writeFileSync(stateFile, JSON.stringify({ ...st, enabled: false }))
  const again = apply(fakeCtx().ctx, { home, patchAutoheal: false })
  assert.equal(again.layers.inject, false)
  cleanup()
})

test('没有 dshGo 桥接时其余功能照常注册', () => {
  const { home, cleanup } = fixture()
  const out = { sections: [], hooks: [], tools: [], commands: [] }
  const ctx = {
    systemPrompt: { section: (s) => out.sections.push(s) },
    on: (e) => out.hooks.push(e),
    inject: (s, cb) => cb(ctx),
    tools: { register: (t) => out.tools.push(t) },
    commands: { register: (c) => out.commands.push(c) },
  }
  assert.doesNotThrow(() => apply(ctx, { home, patchAutoheal: false }))
  assert.equal(out.tools.length, 12)
  cleanup()
})

test('DEFAULTS 关键开关都在，且默认全开', () => {
  for (const key of ['enabled', 'dropConflicts', 'capabilityProtocol', 'categories', 'textpatch', 'patchAutoheal', 'loopHint', 'pressureEnabled', 'playbookEnabled', 'recoverRefusal', 'stripMnemon']) {
    assert.ok(key in DEFAULTS, `DEFAULTS 缺 ${key}`)
  }
  assert.equal(DEFAULTS.enabled, true)
  assert.equal(DEFAULTS.textpatch, 'auto')
  assert.equal(DEFAULTS.pressureMax, 4)
})

test('宿主完全没有服务时 fail-open，不抛错', () => {
  const { home, cleanup } = fixture()
  assert.doesNotThrow(() => apply({}, { home, patchAutoheal: false }))
  cleanup()
})

// 回归（2026-12-04）：index.js 里引用了没 import 的 patchSnapshot，
// 自检块被 try/catch 兜住 → 只打一句「自检未接管：patchSnapshot is not defined」，
// 自检层从此永远不跑，而所有测试照样绿。这里用「装配期不许有未接管告警」把它钉住。
test('装配期没有「未接管」告警（接线错误会静默失效）', () => {
  const { home, cleanup } = fixture()
  const { ctx } = fakeCtx()
  const warnings = []
  apply(ctx, { home, patchAutoheal: false, warn: (m) => warnings.push(String(m)) })
  const bad = warnings.filter((m) => /未接管|is not defined|Cannot read|undefined/.test(m))
  assert.deepEqual(bad, [], `装配期出现接线告警：\n${bad.join('\n')}`)
  cleanup()
})

// 回归（2026-12-04）：purge_doctor 的 output 里写了 presentationMeta: null，
// 宿主校验要求「对象或不出现」，整个工具注册失败——只在 native-diag.log 留一行。
// 这里遍历所有注册的工具，把 output 三件套的形态钉死。
test('每个工具的 output 形态合法（schema + render，presentationMeta 不写 null）', () => {
  const { home, cleanup } = fixture()
  const { ctx, out } = fakeCtx()
  apply(ctx, { home, patchAutoheal: false, warn: () => {} })
  assert.equal(out.tools.length, 12)
  for (const tool of out.tools) {
    assert.ok(tool.output, `${tool.name} 没有 output`)
    assert.equal(typeof tool.output.schema, 'object', `${tool.name}.schema 不是对象`)
    assert.equal(typeof tool.output.render, 'function', `${tool.name}.render 不是函数`)
    // presentationMeta 允许省略，允许惰性函数（toolCard 就是函数），也允许对象；但不允许 null
    const meta = tool.output.presentationMeta
    const ok = meta === undefined || typeof meta === 'function' || (meta && typeof meta === 'object')
    assert.ok(ok, `${tool.name}.presentationMeta 只能省略 / 函数 / 对象，实际 ${String(meta)}`)
  }
  cleanup()
})

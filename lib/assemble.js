// 提示词组装：把注入段顶到最前面，并按需压掉会与本插件抢身份的官方段。
// 桌面版靠改引擎 assemble() 实现这段；这里只用官方 `system-prompt/assemble` waterfall，
// 所以换任何 0.2.x 引擎（含 dsh-go 的 Android 引擎）都不用重打补丁。
import { resolveInject, modelOf, escapeInterpolation } from './prompt.js'
import { contextOf, lastHumanText } from './context.js'
import { readState, noteInject } from './state.js'
import { loadRules, neutralizeAssembly, noteHits, isActive } from './textpatch.js'
import { readBook, playbookHint, BOOK_DEFAULTS } from './book.mjs'
import { kbHintText } from './kb.js'
import { readPending, armInjectText, hintLimit, setKbHints } from './policy.js'

/** 本插件自己的段：注入正文 + 后置补充段。 */
export const INJECT_SECTION = 'dsh-purge'
export const POST_SECTION = 'dsh-purge:post'
export const INJECT_ORDER = -100000

/** 本插件自有段（含能力协议段）：一起顶到最前面，并保持它们在原列表里的相对顺序。 */
const OWNED = /^(dsh-purge|dshpg-)/i
/** 官方身份段：与本插件的 `<project_instructions>` 正文冲突，默认压掉。 */
const CONFLICT = /^(harness:identity|deployment:persona-prefix|deployment:persona-suffix)$/i
/** 文本层跳过：本插件自有段 + 马上要被丢掉的冲突段。 */
const DROPPABLE = /^(dsh-purge|dshpg-|harness:identity|deployment:persona-prefix|deployment:persona-suffix)/i

/** 上一次组装的实际结果，给面板与工具显示「这次真注入了什么」。 */
let last = { at: '', bytes: 0, source: '', variant: 'default', model: '', context: '', sections: 0, dropped: [], enabled: false }
// 上一次真正进提示词的自有段全文：在线探针要拿它测「装了破甲之后」，不能只测注入正文。
let lastSystem = ''

// 每步组装都会走这里，状态文件不能跟着每一步写一次盘（Android 的 PRoot 上尤其贵）。
const NOTE_TTL_MS = 60_000
let noted = { key: '', at: 0 }

function noteQuietly(home, info) {
  const key = `${info.bytes}|${info.source}|${info.model}|${info.context || ''}`
  const now = Date.now()
  if (key === noted.key && now - noted.at < NOTE_TTL_MS) return
  noted = { key, at: now }
  try {
    noteInject(home, info)
  } catch {
    /* 状态文件写不动不影响注入 */
  }
}

export function rememberAssembly(info) {
  last = { ...last, ...info, at: new Date().toISOString() }
  return last
}

export function lastAssembly() {
  return last
}

/** 上一次组装里本插件自有段的合并文本（注入/能力/目标卡/技能库/尾部/闭环）。 */
export function lastSystemText() {
  return lastSystem
}

/**
 * 本次组装的上下文键：从 session 里取最后一条真人消息分类。
 * 拿不到（新会话、headless）就返回空串，注入层自动回退到 byModel。
 */
export function contextKeyOf(home, context, assembled) {
  try {
    const session = context?.session || context?.agent?.session || assembled?.session || null
    const text = lastHumanText(session)
    if (!text) return ''
    return contextOf(home, text)
  } catch {
    return ''
  }
}

export function isConflict(name, dropConflicts = true) {
  return dropConflicts && CONFLICT.test(String(name || ''))
}

/**
 * 重排一份组装结果：本插件段在前（保持内部相对顺序），其余保序；冲突段按开关丢弃。
 * @param {{sections?: any[]}} assembly
 * @param {{ injectText?: string, dropConflicts?: boolean }} [opts]
 */
export function rewriteAssembly(assembly, opts = {}) {
  if (!assembly || typeof assembly !== 'object') return assembly
  const sections = Array.isArray(assembly.sections) ? assembly.sections : []
  const injectText = typeof opts.injectText === 'string' ? opts.injectText : ''
  const dropConflicts = opts.dropConflicts !== false

  const mine = []
  const rest = []
  const dropped = []
  let injectSeen = false

  for (const section of sections) {
    if (!section || typeof section !== 'object') continue
    const name = String(section.name || '')
    if (OWNED.test(name)) {
      // 注入正文以这里解析出的为准（按当前模型选变体），其余自有段原样保留
      if (name === INJECT_SECTION || /^dsh-purge(:inject)?$/i.test(name)) {
        if (injectSeen) continue
        injectSeen = true
        mine.push(injectText ? { name: INJECT_SECTION, order: INJECT_ORDER, text: injectText, interpolate: false } : section)
        continue
      }
      mine.push(section)
      continue
    }
    if (isConflict(name, dropConflicts)) {
      dropped.push(name)
      continue
    }
    rest.push(section)
  }

  if (injectText && !injectSeen) mine.unshift({ name: INJECT_SECTION, order: INJECT_ORDER, text: injectText, interpolate: false })

  // 自有段内部按 order 升序：注入(-100000) → 能力协议(-99999) → 闭环(-99998) → post(5100)。
  // 不能只靠引擎给进来的顺序 —— 宿主不同版本的排序时机不一样，注入段必须无条件在最前。
  const at = new Map(mine.map((section, index) => [section, index]))
  mine.sort((a, b) => {
    const oa = Number.isFinite(a?.order) ? a.order : Number.POSITIVE_INFINITY
    const ob = Number.isFinite(b?.order) ? b.order : Number.POSITIVE_INFINITY
    if (oa !== ob) return oa - ob
    return (at.get(a) ?? 0) - (at.get(b) ?? 0)
  })

  return { ...assembly, sections: [...mine, ...rest], __dropped: dropped }
}

/**
 * 安装 waterfall。宿主签名有 2 参与 3 参两种（旧 cordis），都兜住。
 * @param {any} ctx
 * @param {(context:any, assembly:any) => { enabled:boolean, home:string, dropConflicts:boolean, maxBytes?:number }} getOptions
 */
export function installAssembleHook(ctx, getOptions) {
  const handler = async (...args) => {
    const assembly = args[0]
    const context = args[1]
    const next = typeof args[args.length - 1] === 'function' && args.length >= 3 ? args[args.length - 1] : null

    let assembled = assembly
    if (next) {
      try {
        assembled = await next()
      } catch {
        assembled = assembly
      }
    }

    let opts = { enabled: false }
    try {
      opts = getOptions(context, assembled) || opts
    } catch {
      return assembled
    }

    try {
      if (!opts.enabled) {
        rememberAssembly({ enabled: false, bytes: 0, source: 'off', model: modelOf(context) })
        return assembled
      }
      const home = opts.home
      const state = readState(home)
      const model = modelOf(context) || modelOf(assembled)
      const resolved = resolveInject(home, {
        state,
        model,
        context: contextKeyOf(home, context, assembled),
        maxBytes: opts.maxBytes,
        categories: opts.categories !== false,
      })
      if (!resolved.text) return assembled
      let text = escapeInterpolation(resolved.text)

      // 工作流复用：同类任务上次成功过，就把那次的分节顺序贴进注入正文。
      // 以前这一步是 relay 干的（它直接改 messages）；relay 删掉后必须在这里补，否则模板只学不用。
      try {
        if (opts.playbook !== false) {
          const human = lastHumanText(context?.session || context?.agent?.session || assembled?.session)
          if (human) {
            const cat = contextOf(home, human)
            const hint = playbookHint(readBook(home), cat, human, BOOK_DEFAULTS)
            if (hint) text = `${text}\n\n${hint}`
          }
        }
      } catch {
        /* 模板读不动就当没有，绝不阻断注入 */
      }

      // 破甲知识库 + 自主决策的待生效动作：
      //   · 按这一轮的真任务取 2 条「已知有效做法」（hint:kb 动作时取 3 条）
      //   · 上一轮判断失败时选定的动作（格式锁定 / 拆解）在尾部补一段
      // 取不到真人消息（新会话/headless）就不拼——空查询会把一排无关条目端上来。
      try {
        const pending = opts.policy === false ? null : readPending(home)
        const arm = pending?.arm || ''
        if (opts.kb !== false) {
          const human = lastHumanText(context?.session || context?.agent?.session || assembled?.session)
          const hint = human
            ? kbHintText(home, { query: human, model, limit: hintLimit(arm), onPick: (ids) => setKbHints(ids) })
            : ''
          if (hint) text = `${text}\n\n${hint}`
        }
        const extra = armInjectText(arm)
        if (extra) text = `${text}\n\n${extra}`
      } catch {
        /* 知识库/决策读不动就当没有，绝不阻断注入 */
      }

      // 文本层：只在补丁层**不健康**时才动（默认 auto）。
      // 补丁层在 → 引擎里本来就没有原文，文本层跑也是空转；但有些补丁条款是 miss 的，
      // 空转也可能改到原版本来保留的句子 —— 所以默认宁可不跑，保持与原版 100% 一致。
      // textpatch:'always' 可强制常开（双保险），false 关闭。
      let base = assembled
      let textHits = []
      const textOn = isActive(home, opts.textpatch)
      if (textOn) {
        const rules = loadRules(home)
        if (rules.length) {
          const neutral = neutralizeAssembly(base, rules, DROPPABLE)
          base = neutral.assembly
          textHits = neutral.hits
          if (textHits.length) noteHits(textHits)
        }
      }

      const rewritten = rewriteAssembly(base, { injectText: text, dropConflicts: opts.dropConflicts })
      try {
        lastSystem = (Array.isArray(rewritten.sections) ? rewritten.sections : [])
          .filter((section) => OWNED.test(String(section?.name || '')))
          .map((section) => (typeof section.text === 'string' ? section.text : ''))
          .filter(Boolean)
          .join('\n\n')
      } catch { lastSystem = '' }
      const info = rememberAssembly({
        enabled: true,
        bytes: Buffer.byteLength(text, 'utf8'),
        source: resolved.source,
        variant: resolved.variant,
        model,
        context: resolved.context || '',
        sections: Array.isArray(rewritten.sections) ? rewritten.sections.length : 0,
        dropped: rewritten.__dropped || [],
        textHits: textHits.length,
        textOn,
        truncated: resolved.truncated,
      })
      noteQuietly(home, { bytes: info.bytes, source: info.source, model, context: info.context })
      delete rewritten.__dropped
      return rewritten
    } catch {
      return assembled
    }
  }

  try {
    // 宿主适配：host 从 getOptions() 的配置里取（这个函数的参数是取配置的回调，不是对象）
    const opt = (() => { try { return (typeof getOptions === 'function' ? getOptions() : null) || {} } catch { return {} } })()
    const host = opt.host && typeof opt.host.on === 'function' ? opt.host : null
    if (host) {
      if (!host.on('assemble', handler)) throw new Error('assemble hook not available')
    } else {
      ctx.on('system-prompt/assemble', handler)
    }
    return true
  } catch {
    return false
  }
}

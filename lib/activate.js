// 一键开启：「开破甲」从一个开关，升级成「三层都到位 + 说清要不要重启」。
//
// 改造前的三个入口各做一半：
//   · `/purge on`   只把 state.enabled 改成 true，正文空着也不管、补丁没打也不管
//   · `/purge apply` 会补正文，但补丁层不动
//   · `purge_apply` 工具同上
// 于是用户「开了」之后，面板照样红灯（补丁没打），还得自己想起来去点补丁自愈、再重启一次。
//
// 这里把三层收成一次调用：注入层（开 + 正文缺失就写）、文本层（报当前模式）、
// 补丁层（探针 + 待打就重打），并把「要不要重启」当成结论的一部分返回。
// 依赖全部可注入：测试里不碰真实引擎包，也不写用户的文件。
import { dshHome } from './home.js'
import { setEnabled } from './state.js'
import { seedInject } from './prompt.js'
import { summarize, healNow } from './patch.js'
import { patchSnapshot } from './view.js'
import { ruleCount, resolveMode, isActive } from './textpatch.js'

const KB = (bytes) => `${((Number(bytes) || 0) / 1024).toFixed(1)} KB`

/**
 * 开启破甲三层。
 * @param {string} [home]
 * @param {{force?:boolean, config?:any, warn?:(m:string)=>void,
 *          seed?:Function, probe?:Function, summarize?:Function, heal?:Function}} [opts]
 * @returns {{ok:boolean, enabled:boolean, written:boolean, bytes:number, restartRequired:boolean,
 *            patch:{ok:boolean,total:number,applied:number,pending:number},
 *            textpatch:{mode:string,rules:number,active:boolean},
 *            stages:Array<{id:string,label:string,status:'done'|'fixed'|'failed',detail:string}>,
 *            message:string, short:string}}
 */
export function activate(home = dshHome(), opts = {}) {
  const warn = typeof opts.warn === 'function' ? opts.warn : () => {}
  const seedFn = typeof opts.seed === 'function' ? opts.seed : seedInject
  const probeFn = typeof opts.probe === 'function' ? opts.probe : patchSnapshot
  const sumFn = typeof opts.summarize === 'function' ? opts.summarize : summarize
  const healFn = typeof opts.heal === 'function' ? opts.heal : healNow
  const stages = []

  // 1) 注入层：先开门，再确保里面有正文。
  //    顺序不能反——正文写完才叫「开着并且有东西」，中间失败也仍然是开着的状态，
  //    用户点第二次时不会因为「上次没开」而走进另一条分支。
  setEnabled(home, true)
  let seeded = { written: false, bytes: 0 }
  try {
    seeded = seedFn(home, { force: opts.force === true }) || seeded
  } catch (error) {
    seeded = { written: false, bytes: 0, error: String(error?.message || error) }
  }
  const bytes = Number(seeded.bytes) || 0
  const bodyOk = bytes > 0
  stages.push({
    id: 'inject',
    label: '注入层',
    status: bodyOk ? 'done' : 'failed',
    detail: bodyOk ? `正文 ${KB(bytes)}${seeded.written ? '（新写入）' : ''}` : `正文没写出来${seeded.error ? `：${seeded.error}` : ''}`,
  })

  // 2) 文本层：只报告，不改用户选定的模式。
  //    auto 本来就会在补丁坏的时候接管，这里擅自改成 always 等于替用户做了决定。
  const mode = (() => { try { return resolveMode(home, opts.config?.textpatch) } catch { return 'auto' } })()
  const rules = (() => { try { return ruleCount(home) } catch { return 0 } })()
  const active = (() => { try { return isActive(home, opts.config?.textpatch) } catch { return false } })()
  stages.push({
    id: 'textpatch',
    label: '文本层',
    status: rules > 0 ? 'done' : 'failed',
    detail: rules > 0 ? `${mode} · ${rules} 条规则${active ? ' · 正在接管' : ' · 待命'}` : '规则表是空的（重装插件）',
  })

  // 3) 补丁层：探针 → 有得打就打 → 把「要不要重启」带回去。
  let patch = { ok: false, total: 0, applied: 0, pending: 0 }
  let restartRequired = false
  // 补丁层坏在哪：probe（探不到引擎包）/ heal（重打失败）/ ''（没坏）。
  // 用显式标记而不是回头拿文案去正则匹配——文案一改判定就跟着错。
  let patchFailure = ''
  try {
    patch = sumFn(probeFn()) || patch
    if (patch.ok && Number(patch.total) > 0 && Number(patch.pending) > 0) {
      const r = healFn(home, { warn }) || {}
      // 只有「真打了、且没失败」才提示重启；apply-partial（重打失败已回滚）不需要重启，
      // 它需要的是把失败原因告诉用户。
      restartRequired = r.ok !== false && r.action === 'apply' && r.restartRequired !== false
      // 打完再读一次，别拿 heal 之前的数字当现状
      patch = sumFn(probeFn()) || patch
      stages.push({
        id: 'patch',
        label: '补丁层',
        status: r.ok === false ? 'failed' : 'fixed',
        detail: r.ok === false
          ? String(r.message || '重打失败').slice(0, 60)
          : `${patch.applied}/${patch.total} · 已重打${restartRequired ? '，重启引擎生效' : ''}`,
      })
      if (r.ok === false) patchFailure = 'heal'
    } else if (!patch.ok || Number(patch.total) === 0) {
      patchFailure = 'probe'
      stages.push({ id: 'patch', label: '补丁层', status: 'failed', detail: `探不到引擎包${patch.error ? `：${String(patch.error).slice(0, 40)}` : ''}` })
    } else {
      stages.push({ id: 'patch', label: '补丁层', status: 'done', detail: `${patch.applied}/${patch.total} 已生效` })
    }
  } catch (error) {
    patch = { ok: false, total: 0, applied: 0, pending: 0, error: String(error?.message || error) }
    patchFailure = 'probe'
    stages.push({ id: 'patch', label: '补丁层', status: 'failed', detail: `探针异常：${String(error?.message || error).slice(0, 40)}` })
  }

  const patchText = Number(patch.total) > 0 ? `${Number(patch.applied) || 0}/${patch.total}` : '无法判定'
  const patchStage = stages.find((s) => s.id === 'patch')
  const patchProbeFailed = patchFailure === 'probe'
  const patchHealFailed = patchFailure === 'heal'
  // ok 只在「三层最后都没卡住」时为 true。补丁层探不到也如实算「没全开」——
  // 工具调用方靠这个字段决定要不要继续排查，写好看没用。
  const ok = bodyOk && !stages.some((s) => s.status === 'failed')

  // 人话结论：先回答「现在能不能用」，再说「还差什么」。
  let message
  if (!bodyOk) {
    message = `破甲只开了一半：注入正文没写出来${seeded.error ? `（${seeded.error}）` : ''}。确认磁盘可写，再点一次。`
  } else if (patchHealFailed) {
    // 失败优先于「重启」：回滚过的补丁不会因为重启就好了，先让人看见失败原因。
    message = `注入层与文本层已开（正文 ${KB(bytes)}），补丁重打没成功：${String(patchStage.detail).slice(0, 60)}。`
  } else if (patchProbeFailed) {
    message = `注入层与文本层已开（正文 ${KB(bytes)}），补丁层探不到引擎包。引擎装好或升级后点「补丁自愈」再试。`
  } else if (restartRequired) {
    message = `破甲已开启：正文 ${KB(bytes)} · 补丁 ${patchText}。补丁刚重打，重启一次引擎后满配。`
  } else {
    message = `破甲已开启：正文 ${KB(bytes)} · 补丁 ${patchText} · 文本层 ${mode}。`
  }

  // 状态条/提示用的一句话，≤40 字
  const short = !bodyOk
    ? '开启失败：正文没写出来'
    : restartRequired
      ? '已开启 · 补丁重打，重启生效'
      : patchProbeFailed || patchHealFailed
        ? '已开启 · 补丁层待修'
        : `已开启 · 补丁 ${patchText}`

  return {
    ok,
    enabled: true,
    written: Boolean(seeded.written),
    bytes,
    restartRequired,
    patch: {
      ok: Boolean(patch.ok),
      total: Number(patch.total) || 0,
      applied: Number(patch.applied) || 0,
      pending: Number(patch.pending) || 0,
    },
    textpatch: { mode, rules, active },
    stages,
    message,
    short,
  }
}

/** 把 activate 的结果铺成人读的多行（/purge on 用）。 */
export function activateText(result) {
  const mark = { done: '✓', fixed: '↻', failed: '✗' }
  return [result.message, ...result.stages.map((s) => `${mark[s.status] || '·'} ${s.label}：${s.detail}`)].join('\n')
}

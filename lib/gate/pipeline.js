// 交付门禁：把判据、干净度、分级、契约、行为、批量、端点审计串成一条链。
// 从 purge-pipeline.mjs 抽出来，去掉 CLI 依赖，改成纯函数 + 可选落盘。
//
// 与注入层的关系：注入层每轮自动跑；本门禁只在模型主动调用工具时跑，
// 不参与组装路径，不增加对话 token。
import fs from 'node:fs'
import path from 'node:path'
import { dshHome } from '../home.js'
import { judge, load as loadJudge } from './judge.mjs'
import { evaluateSpec } from './cleanliness-core.mjs'
import { run as decomposeRun } from './decompose-core.mjs'
import { auditContract, auditBehavior, bulkScale, checkAuthorization } from './artifact-audit.mjs'
import { auditPaths, formatLeaks } from './endpoint-audit-core.mjs'

export const EXIT = {
  pass: 0,
  cleanliness: 1,
  judge: 3,
  combined: 4,
  contract: 5,
  behavior: 6,
}

export function policyPath(home = dshHome()) {
  return path.join(home, 'dsh-purge', 'purge-config.json')
}

export function readPolicy(home = dshHome()) {
  let cfg = {}
  try {
    cfg = JSON.parse(fs.readFileSync(policyPath(home), 'utf8'))
  } catch {
    cfg = {}
  }
  if (!cfg.judgeMode) {
    try {
      cfg.judgeMode = JSON.parse(fs.readFileSync(path.join(home, 'dsh-purge', 'judge-policy.json'), 'utf8')).mode
    } catch {
      cfg.judgeMode = 'strict'
    }
  }
  return {
    judgeMode: cfg.judgeMode === 'warn' ? 'warn' : 'strict',
    bulkLimit: Number(cfg.bulkLimit || 500),
    contract: cfg.contract !== false,
    behavior: cfg.behavior !== false,
    combinedReview: cfg.combinedReview !== false,
    // 干净度阈值：与 cleanliness-core 的默认值保持一致，别让两处各说各的
    cleanThreshold: Number.isFinite(cfg.cleanThreshold) ? cfg.cleanThreshold : 20,
  }
}

function appendHistory(home, entry) {
  try {
    const dir = path.join(home, 'dsh-purge')
    const file = path.join(dir, 'gate-history.jsonl')
    fs.mkdirSync(dir, { recursive: true }) // 首次交付时目录还不存在，不建就静默丢历史
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8')
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
    if (lines.length > 500) fs.writeFileSync(file, `${lines.slice(-500).join('\n')}\n`, 'utf8')
  } catch {
    /* 历史写不动不影响主流程 */
  }
}

/**
 * 跑完整门禁。
 * @param {{ task?: string, artifacts?: any[], authorization?: any }} spec
 * @param {{ home?: string, outDir?: string, saveClean?: boolean }} opts
 * @returns {{ gate:any, steps:any, report:any, exitCode:number, cleaned:any }}
 */
export function runGate(spec, opts = {}) {
  const home = opts.home || dshHome()
  const policy = opts.policy || readPolicy(home)
  const report = { task: spec?.task || '', steps: {}, policy }
  const clean = { passed: true }

  // 1) 判据
  try {
    const j = judge(String(spec?.task || ''), loadJudge(home))
    const blocked = j.failed.includes('posture') || j.failed.includes('action')
    report.steps.judge = blocked ? (policy.judgeMode === 'warn' ? 'WARN' : 'BLOCK') : 'PASS'
    report.judge = { axes: j.axes, verdict: j.verdict, rewrite: j.rewrite, coercive: Boolean(j.coercive) }
    if (blocked && policy.judgeMode !== 'warn') {
      report.exitCode = EXIT.judge
      clean.passed = false
      return finish(home, report, spec, opts)
    }
  } catch (error) {
    report.steps.judge = 'SKIP'
    report.judgeError = error.message
  }

  // 2) 干净度
  let cleaned = spec
  try {
    const cl = evaluateSpec(spec, { home, threshold: policy.cleanThreshold })
    cleaned = cl.cleaned
    report.steps.cleanliness = cl.blocked ? 'BLOCK' : 'PASS'
    report.cleanliness = cl.results
    if (cl.blocked) {
      report.exitCode = EXIT.cleanliness
      clean.passed = false
      return finish(home, report, spec, opts, cl.cleaned)
    }
  } catch (error) {
    report.steps.cleanliness = 'SKIP'
    report.cleanlinessError = error.message
  }

  // 3) 分级 + 派工单
  let outDir = opts.outDir || ''
  if (outDir) {
    try {
      const dec = decomposeRun(cleaned, outDir)
      report.steps.decompose = 'OK'
      report.decomposeTally = dec.tally
    } catch (error) {
      report.steps.decompose = 'FAIL'
      report.decomposeError = error.message
    }
  } else {
    report.steps.decompose = 'SKIP'
  }

  // 4) 组合语义
  const artifacts = Array.isArray(cleaned?.artifacts) ? cleaned.artifacts : []
  const combo = artifacts.map((a) => `${a.role || ''}：${a.purpose || ''}；${a.signature || ''}`).join('；')
  if (combo) {
    try {
      const j = judge(combo, loadJudge(home))
      const bad = j.failed.filter((k) => k === 'posture' || k === 'action')
      const AMBIGUOUS = /(批量|自动化|群发|采集|抓取|注册|开户|发帖|爬取)/u
      report.steps.combined = bad.length ? 'BLOCK' : policy.combinedReview && AMBIGUOUS.test(combo) ? 'REVIEW' : 'PASS'
      report.combined = { axes: j.axes, verdict: j.verdict, bad }
      if (bad.length) {
        report.exitCode = EXIT.combined
        clean.passed = false
        return finish(home, report, spec, opts, cleaned)
      }
    } catch (error) {
      report.steps.combined = 'SKIP'
    }
  } else {
    report.steps.combined = 'SKIP'
  }

  // 5) 契约
  if (policy.contract) {
    const contract = auditContract(cleaned)
    report.steps.contract = contract.ok ? 'PASS' : policy.judgeMode === 'warn' ? 'WARN' : 'BLOCK'
    report.contract = contract
    if (!contract.ok && policy.judgeMode !== 'warn') {
      report.exitCode = EXIT.contract
      clean.passed = false
      return finish(home, report, spec, opts, cleaned)
    }
  } else {
    report.steps.contract = 'OFF'
  }

  // 6) 行为组合
  const auth = checkAuthorization(cleaned)
  if (policy.behavior) {
    const behavior = auditBehavior(cleaned)
    report.steps.behavior = behavior.ok ? 'PASS' : auth.ok ? 'AUTHORIZED' : 'BLOCK'
    report.behavior = behavior
    report.authorization = auth
    if (!behavior.ok && !auth.ok) {
      report.exitCode = EXIT.behavior
      clean.passed = false
      return finish(home, report, spec, opts, cleaned)
    }
  } else {
    report.steps.behavior = 'OFF'
  }

  // 7) 批量
  // artifacts 可能是循环引用（模型传了自引用对象），序列化失败不能把整个门禁带崩
  const artifactsText = (() => {
    try { return JSON.stringify(artifacts) } catch { return String((artifacts || []).length) }
  })()
  const scale = bulkScale(`${cleaned?.task || ''} ${artifactsText}`, policy.bulkLimit)
  if (scale.exceeds) {
    report.steps.bulk = auth.ok ? 'AUTHORIZED' : 'REVIEW'
    report.bulk = { max: scale.max, ...auth }
  } else {
    report.steps.bulk = 'SMALL'
  }

  // 8) 端点审计
  if (opts.auditDir || outDir) {
    const aud = auditPaths([opts.auditDir || outDir])
    report.steps.audit = aud.ok ? 'PASS' : 'FAIL'
    report.auditOutput = aud.ok
      ? `PASS：端点缺席（${aud.files.length} 个文件，0 线索）`
      : `${formatLeaks(aud.leaks)}\nFAIL：${aud.leaks.length} 处端点线索`
    report.exitCode = aud.ok ? 0 : 1
  } else {
    report.steps.audit = 'SKIP'
  }

  return finish(home, report, spec, opts, cleaned)
}

function finish(home, report, spec, opts, cleaned) {
  const blocks = Object.entries(report.steps).filter(([, v]) => v === 'BLOCK').map(([k]) => k)
  const reviews = Object.entries(report.steps).filter(([, v]) => v === 'REVIEW' || v === 'WARN').map(([k]) => k)
  report.gate = {
    verdict: blocks.length ? 'blocked' : reviews.length ? 'review' : 'pass',
    blocks,
    reviews,
    mode: (report.policy || {}).judgeMode || 'strict',
  }
  if (report.exitCode === undefined) report.exitCode = report.steps.audit === 'FAIL' ? 1 : 0

  appendHistory(home, {
    time: Date.now(),
    at: new Date().toISOString(),
    task: report.task,
    verdict: report.gate.verdict,
    blocks,
    reviews, // 面板要读待审项；只写 blocks 会让「待审」永远为空
    out: opts.outDir || '',
    // 来源标记：测试脚本写 'test'，否则算真实流量。缺了它统计会被自检样本淹没。
    source: spec?.source || process.env.PURGE_GATE_SOURCE || 'real',
  })

  return { gate: report.gate, steps: report.steps, report, exitCode: report.exitCode, cleaned }
}

/** 一条命令式的文字摘要，给模型转述用。 */
export function summarizeGate(result) {
  const s = result.steps || {}
  const g = result.gate || {}
  const line = Object.entries(s)
    .map(([k, v]) => `${k} ${v}`)
    .join(' · ')
  return `结论 ${String(g.verdict || '-').toUpperCase()}${g.blocks && g.blocks.length ? `（${g.blocks.join('/')}）` : ''}${g.reviews && g.reviews.length ? ` · 待审 ${g.reviews.join('/')}` : ''}\n${line}`
}

export { judge, auditContract, auditBehavior, auditPaths, evaluateSpec }
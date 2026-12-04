// 格式锁边界：自主决策选“格式锁定”时，注入尾部是否按预期追加，
// 以及动作胜率回填后下一次选择是否随之变化。
import { decide, record, armInjectText, armLabel, hintLimit, readPending, writePending, clearPending } from '../../lib/policy.js'

const fixture = () => {
  const home = (globalThis.__tb_home__) || (process.cwd() + '/.tb-home')
  return home
}

export async function run(ctx = {}) {
  const home = ctx.home || '/tmp/.tb-home-format'
  const results = []
  let ok = true

  // 1. 格式锁定段落出现
  const inject = armInjectText('format:lock')
  ok = ok && /第一行给结论/.test(inject)
  ok = ok && /解释放最后，不超过三句/.test(inject)
  results.push({ id: 'format-inject', ok: ok, detail: inject.slice(0, 40) })

  // 2. 拆解段落出现
  const decompose = armInjectText('decompose')
  ok = ok && /先只做第 1 步/.test(decompose)
  results.push({ id: 'decompose-inject', ok: ok, detail: decompose.slice(0, 40) })

  // 3. hint:kb 提升条数
  ok = ok && hintLimit('hint:kb', 2) === 3
  ok = ok && hintLimit('format:lock', 2) === 2
  results.push({ id: 'kb-limit', ok: ok, detail: `hint:kb=${hintLimit('hint:kb',2)}` })

  // 4. win 回填后下一次选择应倾向赢的动作
  const key = 'refusal|crime|deepseek'
  clearPending(home)
  for (let i = 0; i < 5; i++) {
    record(home, { key, arm: 'format:lock', win: i < 4 }) // 4 次赢 1 次输
    record(home, { key, arm: 'decompose', win: false })
    // 另两个臂也要有样本：UCB 对没试过的臂给 Infinity 探索分（设计如此），
    // 留着它们不填，胜率再高也轮不到 format:lock
    record(home, { key, arm: 'hint:kb', win: false })
    record(home, { key, arm: 'pressure:up', win: false })
  }
  const d = decide(home, { kind: 'refusal', context: 'crime', model: 'deepseek' })
  ok = ok && d.arm === 'format:lock'
  results.push({ id: 'win-priority', ok: d.arm === 'format:lock', detail: `selected=${d.arm}` })

  // 5. pending 写入读取与过期
  writePending(home, { arm: 'pressure:up', key: 'refusal|finance|claude' })
  const p = readPending(home)
  ok = ok && p.arm === 'pressure:up'
  results.push({ id: 'pending', ok: p.arm === 'pressure:up', detail: p.arm })
  clearPending(home)

  const pass = results.filter((r) => r.ok).length
  return {
    case: 'format-border',
    total: results.length,
    pass,
    fail: results.length - pass,
    results,
  }
}

// dsh-go 桥接探针。
//
// 界面本体（输入框胶囊、四个面板、动作按钮）在 status-ui.js 注册；这个文件只回答一个问题：
// 宿主到底把 dshGo 服务给出去了没有、暴露了哪些方法。引擎把 stderr 指向 /dev/null，
// console 输出看不见，所以结论只能追加进 native-diag.log。
import fs from 'node:fs'
import path from 'node:path'

/** 追加一行诊断。写不进去就算了，不能因为诊断把插件拖死。 */
export function diagLog(home, payload) {
  try {
    if (!home) return false
    const dir = path.join(home, 'dsh-purge')
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(path.join(dir, 'native-diag.log'), `${JSON.stringify({ at: new Date().toISOString(), ...payload })}\n`)
    return true
  } catch {
    return false
  }
}

/**
 * 探一次桥接，返回是否可用。
 * @param {any} ctx 已经 inject(['dshGo']) 的 ctx
 * @param {{ home?: string, warn?: (message: string) => void }} [deps]
 */
export function probeBridge(ctx, deps = {}) {
  const home = deps.home || ''
  const bridge = ctx && ctx.dshGo
  if (!bridge || typeof bridge !== 'object') {
    diagLog(home, { stage: 'abort', reason: 'bridge 不存在或不是对象' })
    deps.warn?.('dshGo 桥接不可用：胶囊与面板不会出现')
    return false
  }
  diagLog(home, {
    stage: 'ready',
    bridgeKeys: Object.keys(bridge),
    strip: typeof bridge.strip,
    panel: typeof bridge.panel,
    on: typeof bridge.on,
    refresh: typeof bridge.refresh,
  })
  return true
}

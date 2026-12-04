// 界面数据「跟着文件走」的小工具。
//
// 为什么不用 fs.watch：这台机器是 Android proot，inotify 不一定可用，
// 拿不到事件时 fs.watch 会静默地什么都不报——面板就一直停在打开那一刻的数据。
// 为什么不用 fs.watchFile：它要等第一次 stat 才有基线，基线之前写的文件会被吞掉
// （实测「刚改完正文，面板没反应」）；而且每个文件一个监听，取消时要逐个 unwatch。
// 这里自己轮询 stat，基线在建立监听的那一刻同步取，文件不存在也能挂上（之后创建会通知）。
//
// 为什么弹掉重样的通知：一次保存往往连着几个文件的 mtime 一起动
// （写正文 → 改 state.json → 改 patch-state.json），不合并就会连推三次，
// 每次都要跑一遍 collect()，手机上是白热。
import fs from 'node:fs'

// 指纹不能只看 mtime：这台机器的文件系统时间戳精度是毫秒级以下，
// 同一个 tick 里连写两次（点一下按钮 → 写正文 + 写 state.json）两条 mtime 可能一样，
// 于是「改了但面板没反应」。小文件直接算内容指纹——面板只在打开时监听，
// 25 KB 的正文每 2 秒扫一遍是白送的开销，换来的是「改了就一定看见」。
const MAX_HASH_BYTES = 1024 * 1024

const sig = (file) => {
  try {
    const st = fs.statSync(file)
    if (st.size > MAX_HASH_BYTES) return `${st.mtimeMs}:${st.size}`
    const buf = fs.readFileSync(file)
    let h = 2166136261
    for (let i = 0; i < buf.length; i += 1) {
      h ^= buf[i]
      h = Math.imul(h, 16777619)
    }
    return `${st.size}:${h >>> 0}`
  } catch {
    return 'missing'
  }
}

/**
 * 监听一批文件，任意一个变化就回调（已合并抖动）。
 * @param {string[]} files
 * @param {() => void} onChange
 * @param {{intervalMs?:number, debounceMs?:number}} [opts]
 * @returns {() => void} 取消监听
 */
export function watchFiles(files, onChange, opts = {}) {
  const list = (Array.isArray(files) ? files : [files]).filter(Boolean)
  const interval = Number(opts.intervalMs) > 0 ? Number(opts.intervalMs) : 2000
  const debounce = Number(opts.debounceMs) >= 0 ? Number(opts.debounceMs) : 400
  let timer = null
  let closed = false

  const fire = () => {
    if (closed) return
    if (debounce === 0) {
      try { onChange() } catch { /* 回调坏了不能连累监听 */ }
      return
    }
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      if (closed) return
      try { onChange() } catch { /* 同上 */ }
    }, debounce)
    if (timer && typeof timer.unref === 'function') timer.unref()
  }

  // 基线同步取：挂监听前就存在的文件不会被当成「刚变化」
  const baseline = new Map(list.map((file) => [file, sig(file)]))

  const poll = () => {
    if (closed) return
    let changed = false
    for (const file of list) {
      const now = sig(file)
      if (now !== baseline.get(file)) {
        baseline.set(file, now)
        changed = true
      }
    }
    if (changed) fire()
  }

  const tick = setInterval(poll, interval)
  // unref：面板关掉之后这个轮询不该成为「进程退不掉」的理由
  if (typeof tick.unref === 'function') tick.unref()

  return () => {
    closed = true
    if (timer) clearTimeout(timer)
    timer = null
    clearInterval(tick)
  }
}

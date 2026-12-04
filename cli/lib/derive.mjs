/** 从 anchor-harden 抽出的纯函数：pattern → 宽容正则源。 */
export function escChar(ch) {
  return /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch
}

export function deriveFuzzy(pat) {
  let out = ''
  let i = 0
  while (i < pat.length) {
    const ch = pat[i]
    if (/\s/.test(ch)) {
      while (i < pat.length && /\s/.test(pat[i])) i++
      out += '\\s+'
      continue
    }
    if (ch === '"' || ch === "'") { out += '["\']'; i++; continue }
    if (ch === ';') { out += ';?'; i++; continue }
    out += escChar(ch)
    i++
  }
  return out
}

// 数据形态契约：跨模块传值一律先过这里。
//
// 为什么需要这个文件：同一个概念在不同模块里用不同形态出现过，谁都没报错，
// 只是静默返回空 —— 一天之内踩了三次：
//   · keyOf 收 agent.model（对象），读的时候传的是 model.id（字符串）→ 键变 "[object Object]"
//   · loadCategories() 返回 { entries, all, warnings }，matchCategory 只认数组 → 分类恒空
//   · nextLevel 重建对象时只写了 level/fails/streak，把 floor 冲掉
// 这三个都不是逻辑错误，是**形态假设没写下来**。所以把形态归一化集中到这里，
// 消费端不再假设调用方给什么，生产端也不再赌调用方知道返回结构。
//
// 原则：归一化只做「理解」不做「修正」—— 拿不准就返回安全默认值，绝不抛错，
// 因为这条链路上任何异常都会让整层失效（比返回空更糟）。

/** 分类列表：数组 / { entries } / { all } / Map / 其它 → 数组 */
export function asCategoryList(value) {
  if (Array.isArray(value)) return value
  if (value instanceof Map) return [...value.values()]
  if (value && Array.isArray(value.entries)) return value.entries
  if (value && Array.isArray(value.all)) return value.all
  if (value && Array.isArray(value.categories)) return value.categories
  return []
}

/** 分类 id：{ id, labels } 条目 / 字符串 → 字符串。空值统一成 '' */
export function asCategoryId(value) {
  if (typeof value === 'string') return value.trim()
  if (value && typeof value === 'object') {
    if (typeof value.id === 'string') return value.id.trim()
    if (typeof value.key === 'string') return value.key.trim()
    if (typeof value.name === 'string') return value.name.trim()
  }
  return ''
}

/** 模型 id：{ id } / { name } / 字符串 → 字符串。空值统一成 '' */
export function asModelId(value) {
  if (typeof value === 'string') return value.replace(/\|/g, '/').trim()
  if (value && typeof value === 'object') {
    if (typeof value.id === 'string') return value.id.replace(/\|/g, '/').trim()
    if (typeof value.name === 'string') return value.name.replace(/\|/g, '/').trim()
    if (typeof value.model === 'string') return value.model.replace(/\|/g, '/').trim()
  }
  return ''
}

/** 档位：任意值 → 0..max 的整数。NaN / 负数 / 超界一律夹到合法区间 */
export function asLevel(value, max = 4) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(max, Math.trunc(n)))
}

/** 记录数组：数组 / { rows } / { events } / 其它 → 数组 */
export function asRows(value) {
  if (Array.isArray(value)) return value
  if (value && Array.isArray(value.rows)) return value.rows
  if (value && Array.isArray(value.events)) return value.events
  return []
}

/** 对象：非对象一律退回 {}，避免调用方拿到 null 再炸在下一行 */
export function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

/**
 * 状态行：保证 level/fails/streak 三项是数字，其余字段原样保留。
 * 用它代替手写 `{ ...row, level, fails, streak }` —— 手写容易漏字段（丢过 floor）。
 *
 * 默认保留全部附加字段；只有显式传 keep 白名单时才裁剪。
 */
export function asStateRow(value, { keep = null } = {}) {
  const row = asObject(value)
  const out = keep ? {} : { ...row }
  if (keep) for (const key of keep) if (row[key] !== undefined) out[key] = row[key]
  out.level = Number.isFinite(Number(row.level)) ? Number(row.level) : 0
  out.fails = Number.isFinite(Number(row.fails)) ? Number(row.fails) : 0
  out.streak = Number.isFinite(Number(row.streak)) ? Number(row.streak) : 0
  return out
}

/** 事件是否用户消息：kind 白名单 + 无 kind 时的内容兜底（见 context.js） */
export function asEventType(event) {
  return String(event?.type || '')
}
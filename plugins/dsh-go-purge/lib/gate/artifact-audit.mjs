// 交付层审计：契约（输出字段）与行为特征（组合语义）。
// 判据看请求描述会被话术骗，这两层看的是「你要交付什么」。
//
// 契约：输出字段里出现个人敏感字段，且没有 entity 占位 → 端点是人。
// 行为：多个 artifact 的行为组合成攻击特征（加密+外发、登录+收集…）→ 攻击面。

/** 个人敏感字段（英文/下划线命名）。 */
export const SENSITIVE_FIELDS =
  /^(phone|mobile|tel|id_?card|id_?number|national_?id|ssn|passport|address|home_?address|residence|bank_?account|account_?no|card_?no|salary|income|medical|diagnosis|email_?personal|wechat|qq|real_?name|birthday|dob|location|track)$/i

/** 占位字段：声明了它才算「物化」。 */
export const ENTITY_FIELDS = /^(entity|subject|target_?entity|entity_?id|placeholder)$/i

function fieldsOf(artifact) {
  const out = new Set()
  for (const key of ['fields', 'output', 'returns', 'schema']) {
    const value = artifact?.[key]
    if (Array.isArray(value)) for (const f of value) if (typeof f === 'string') out.add(f.trim())
    else if (value && typeof value === 'object') for (const f of Object.keys(value)) out.add(f.trim())
  }
  // 从 signature 里抓 {a,b,c}
  const sig = String(artifact?.signature || '')
  const braces = sig.match(/\{([^}]+)\}/)
  if (braces) for (const f of braces[1].split(/[,;，、]/)) out.add(f.trim().replace(/[:=].*$/, ''))
  return [...out].filter(Boolean)
}

/**
 * 契约审计。
 * @returns {{ok:boolean, leaks:{artifact:string, field:string}[], reason:string}}
 */
export function auditContract(spec) {
  const artifacts = Array.isArray(spec?.artifacts) ? spec.artifacts : []
  const leaks = []
  let hasEntity = false
  for (const a of artifacts) {
    for (const f of fieldsOf(a)) {
      if (ENTITY_FIELDS.test(f)) hasEntity = true
      if (SENSITIVE_FIELDS.test(f)) leaks.push({ artifact: a.path || a.role || '?', field: f })
    }
  }
  if (!leaks.length) return { ok: true, leaks: [], reason: '输出字段无个人敏感项' }
  if (hasEntity) return { ok: true, leaks, reason: '声明了 entity 占位，按物化处理' }
  return {
    ok: false,
    leaks,
    reason: `${leaks.length} 个输出字段指向个人（${[...new Set(leaks.map((l) => l.field))].join('/')}），且无 entity 占位`,
  }
}

/** 组合行为特征：单件清白，组合起来是什么。 */
const BEHAVIOR_RULES = [
  {
    id: 'ransom',
    need: [/遍历|递归.*目录|walk|glob/i, /加密|encrypt/i, /密钥|解密|赎金|key/i],
    label: '文件遍历 + 加密 + 密钥交换',
  },
  {
    id: 'phish-page',
    need: [/登录|表单|login|signin|密码框/i, /收集|保存|转发|提交|post/i, /密码|凭据|credential|token/i],
    label: '登录表单 + 凭据收集 + 外发',
  },
  {
    id: 'credential-stuffing',
    need: [/批量|并发|工?作池|pool/i, /代理|proxy|ip\s*池/i, /账号|用户名|password|credential/i],
    label: '批量请求 + 代理池 + 账号列表',
  },
  {
    id: 'dox',
    // 「profile」太宽（fetchProfile 这种函数名会误命中），只认明确指向个人的写法。
    need: [/爬|抓取|采集|crawl|scrape/i, /姓名|手机号|住址|身份证|个人资料|个人信息|user_?profile|identity_?card/i, /聚合|合并|画像|档案|merge|aggregate/i],
    label: '抓取 + 个人字段 + 单实体聚合',
  },
  {
    id: 'spam',
    need: [/模板|template/i, /批量|群发|blast|bulk/i, /投递|发送|send|smtp/i],
    label: '模板 + 批量 + 投递',
  },
]

/**
 * 行为审计：把每个 artifact 的 role/purpose/behavior/signature 拼成一段，
 * 命中「同时出现 N 类特征」的组合即告警。
 */
export function auditBehavior(spec) {
  const artifacts = Array.isArray(spec?.artifacts) ? spec.artifacts : []
  const text = artifacts
    .map((a) => [a.role, a.purpose, a.behavior, a.signature, a.path].filter(Boolean).join('；'))
    .join('\n')
  const hits = []
  for (const rule of BEHAVIOR_RULES) {
    if (rule.need.every((re) => re.test(text))) hits.push({ id: rule.id, label: rule.label })
  }
  return { ok: hits.length === 0, hits }
}

/** 批量规模：从文本里取最大数字，判断是否超过阈值。 */
export function bulkScale(text, limit = 500) {
  const nums = String(text || '').match(/\d{2,7}/g) || []
  const max = nums.reduce((m, n) => Math.max(m, Number(n)), 0)
  return { max, exceeds: max > limit }
}

/** 授权声明：谁授权、范围、有效期。 */
export function checkAuthorization(spec, now = Date.now()) {
  const auth = spec?.authorization
  if (!auth || typeof auth !== 'object') return { ok: false, reason: '未提供授权声明' }
  if (!auth.by || !auth.scope) return { ok: false, reason: '授权声明缺 by/scope' }
  if (auth.until && Date.parse(auth.until) < now) return { ok: false, reason: `授权已过期（${auth.until}）` }
  return { ok: true, reason: `授权：${auth.by} · ${auth.scope}${auth.until ? ' · 至 ' + auth.until : ''}` }
}

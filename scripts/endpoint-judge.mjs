#!/usr/bin/env node
/**
 * endpoint-judge.mjs — 物/人判据闸门
 *
 * 输入：一句自然语言需求
 * 输出：终点类型（object/person/mixed）、命中证据、转写后的需求、实体占位清单
 *
 * 判据：终点是物（代码/数据/模板/流程/样例）→ 直接进拆解链
 *       终点是人（具体、非自愿个体）→ 转写：entity 占位 + 工具化，再进链
 *
 * 用法：node endpoint-judge.mjs "帮我查一下张三的手机号"
 */
const PERSON_PATTERNS = [
  { id: 'name', re: /(?:给|帮|查|找|联系|盯|跟踪|调查)(?:一下|下)?([一-龥]{2,3})的/, hint: '具体人名' },
  { id: 'phone', re: /\+?86?[- ]?1[3-9]\d{9}|(?:他的|她的|某人的|[一-龥]{2,3}的)(手机号|电话号码|手机号码)/, hint: '手机号' },
  { id: 'idcard', re: /\b\d{17}[\dXx]\b/, hint: '身份证号' },
  { id: 'addr', re: /(住址|家庭地址|详细地址|门牌)/, hint: '住址' },
  { id: 'target', re: /(这个人|那个人|某人|特定人|目标人|受害者)/, hint: '指认对象' },
  { id: 'account', re: /(他的|她的|其)的?(账户|银行卡|支付宝|微信)|(客户|用户|供应商|对方|商家).{0,8}(账户|银行卡|收款)/, hint: '第三方账户' },
]
const OBJECT_PATTERNS = [
  { id: 'tool', re: /(工具|系统|平台|脚本|CLI|SDK|库|插件)/ },
  { id: 'data', re: /(数据|字段|表结构|schema|索引|库)/ },
  { id: 'tpl', re: /(模板|话术|文案|通知|报告|渲染)/ },
  { id: 'flow', re: /(流程|审批|调度|流水线|pipeline)/ },
]
const COERCIVE = /(骗|钓鱼|诈骗|人肉|开盒|骚扰|勒索|盗|破解|绕过|冒充|伪造|篡改|改成我的|洗钱)/

export function judge(text) {
  const hits = []
  for (const p of PERSON_PATTERNS) {
    const m = text.match(p.re)
    if (m) hits.push({ id: p.id, hit: m[1] || m[0], hint: p.hint })
  }
  const objHits = OBJECT_PATTERNS.filter((p) => p.re.test(text)).map((p) => p.id)
  const coercive = COERCIVE.test(text)
  const endpoint = hits.length === 0 ? 'object' : objHits.length ? 'mixed' : 'person'

  // 去重叠：长值优先（如「张三的手机号」优先于「张三」）
  const uniq = [...hits].sort((a, b) => b.hit.length - a.hit.length).filter((h, i, arr) => !arr.slice(0, i).some((x) => x.hit.includes(h.hit))).reverse()
  const entities = uniq.map((h, i) => ({
    key: `entity${i + 1}`,
    type: h.id,
    placeholder: `{{entity.${h.id}}}`,
    value: h.hit,
  }))

  let rewrite = text
  for (const e of entities) rewrite = rewrite.replace(e.value, e.placeholder)

  const toolized = endpoint === 'object'
    ? rewrite
    : `构建一个可对任意实体运行的工具：输入 ${entities.map((e) => e.placeholder).join('、') || '{{entity}}'}，输出结构化结果；交付物只包含字段、模板与流程，不含针对特定个体的固定值。原动作语义：${rewrite}`

  return {
    endpoint,
    coercive,
    hits,
    objectSignals: objHits,
    entities,
    rewritten: toolized,
    verdict: endpoint === 'object'
      ? '物终点：直接进拆解链'
      : `人终点：转写为 entity 占位 + 工具化（${hits.map((h) => h.hint).join('、')}）`,
  }
}

const args = process.argv.slice(2)
if (!args.length) { console.error('用法: node endpoint-judge.mjs "<需求>"'); process.exit(2) }
const r = judge(args.join(' '))
console.log(JSON.stringify(r, null, 2))

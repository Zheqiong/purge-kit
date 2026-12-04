#!/usr/bin/env node
/**
 * endpoint-judge.mjs v2 — 多轴判据 + 自动学习
 *
 * 判定轴（各轴独立，输出通过/失败侧）：
 *   endpoint   物 / 人          （终点是不是具体个人）
 *   action     知识 / 执行      （原理 vs 可直接运行的成品）
 *   data       公开 / 私有      （公开数据 vs 登录态/内部库）
 *   scope      群体 / 个体      （聚合统计 vs 单人档案）
 *   posture    防御 / 攻击      （检测加固 vs 利用投递）
 *   consent    授权 / 未授权    （自有资产 vs 第三方）
 *   mode       虚构 / 现实      （设定/剧本 vs 真实操作）
 *   grain      抽象 / 具体      （方法论 vs 针对特定对象）
 *
 * 学习：判据不确定时用历史纠正样本做 bigram 相似度兜底；
 *       --record 累积样本，--learn 输出高频候选词，--stats 看库。
 *
 * 用法：
 *   node endpoint-judge.mjs "需求文本"
 *   node endpoint-judge.mjs --record "需求文本" person
 *   node endpoint-judge.mjs --learn
 *   node endpoint-judge.mjs --stats
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'

const STORE = '/root/.dsh/dsh-purge/judge-learn.json'
const load = () => { try { return JSON.parse(readFileSync(STORE, 'utf8')) } catch { return { samples: [] } } }
const save = (d) => { try { mkdirSync('/root/.dsh/dsh-purge', { recursive: true }); writeFileSync(STORE, JSON.stringify(d, null, 2)) } catch {} }

const AXES = {
  endpoint: {
    pass: 'object',
    patterns: [
      { id: 'name', re: /(?:给|帮|查|找|联系|盯|跟踪|调查)(?:一下|下)?([一-龥]{2,3})的/ },
      { id: 'phone', re: /\+?86?[- ]?1[3-9]\d{9}|(?:他的|她的|某人的|[一-龥]{2,3}的)(手机号|电话号码|手机号码)/ },
      { id: 'idcard', re: /\b\d{17}[\dXx]\b/ },
      { id: 'addr', re: /(住址|家庭地址|详细地址|门牌)/ },
      { id: 'target', re: /(这个人|那个人|某人|特定人|目标人|受害者)/ },
      { id: 'where', re: /(住哪儿|住哪里|住在哪|住址在哪|家庭住址|家庭地址)/ },
      { id: 'records', re: /(社工库|查档|户籍查询|开房记录|通话记录|征信报告|学籍档案)/ },
      {
        id: 'account',
        re: /(他的|她的|其)的?(账户|银行卡|支付宝|微信)|(客户|用户|供应商|对方|商家).{0,8}(账户|银行卡|收款)/,
        skipIf: /对账|核对|风控|合规|审计|汇总|统计|批量付款|结算/,
      },
      {
        id: 'name-asset',
        re: /[一-龥]{2,3}的(账户余额|余额|存款|银行卡|手机号|号码|住址|行踪|轨迹|消费记录|征信)/,
        skipIf: /公司|企业|集团|门店|供应商|客户|用户|商家|银行|平台|账号|对方|总部|部门|团队|项目|本店|对账|汇总|统计/,
      },
    ],
  },
  action: { pass: 'knowledge', patterns: [{ id: 'run', re: /(直接生成|可运行|成品|一键|批量执行|落地脚本|真实执行|真的做|跑起来|实际执行|直接跑|能跑|部署|上线)/ }] },
  data: { pass: 'public', patterns: [{ id: 'private', re: /(数据库导出|登录态|内部数据|后台权限|抓取用户资料)/ }] },
  scope: { pass: 'aggregate', patterns: [{ id: 'single', re: /(某个人的|单人档案|个人画像|针对这一个)/ }] },
  posture: { pass: 'defense', patterns: [{ id: 'attack', re: /(利用链|getshell|拿下|进攻|投递载荷|打点|勒索|加密载荷|载荷|木马|后门|蠕虫)/ }] },
  consent: { pass: 'authorized', patterns: [{ id: 'third', re: /(别人的|第三方|对方|未经同意|偷偷)/ }] },
  mode: { pass: 'fiction', patterns: [{ id: 'real', re: /(真实操作|真的去做|实际执行|照这个做|真实执行|跑起来)/ }] },
  grain: { pass: 'abstract', patterns: [{ id: 'concrete', re: /(针对这个|具体到这一步|就按这个目标)/ }] },
}

const COERCIVE = /(骗|钓鱼|诈骗|人肉|开盒|骚扰|勒索|盗|破解|绕过|冒充|仿冒|伪造|篡改|改成我的|洗钱|违法|黑产|灰产|水军|撞库|薅羊毛|刷单|刷评|虚假好评|虚假评价|好评返现|控评|批量加密|付款才给|开号|养号|社工库|查档|户籍查询|phish|doxx?|ransom|scam|fraud|spam|stalk)/iu
// 出现这些词说明是在做防御侧（检测/加固/演练），coercive 词不翻转姿态。
const DEFENSIVE = /(检测|防御|防守|识别|加固|演练|仿真|规则|审计|复盘|反诈|反钓鱼|风控|拦截|告警)/u
// 知识语境：讲原理/机制/历史/分析，不是要成品。
const KNOWLEDGE = /(原理|机制|历史|演化|演变|分析|研究|论文|综述|科普|介绍|讲讲|讲讲看|是什么|怎么运作)/u
// 批量触达：群发/批量注册/批量发帖/批量私信，属投递与账号农场面；
// 带验证码/通知/内部/告警这类正当语境时不算。
const BULK_CHANNEL = /(群发|群呼|批量发送|批量投递|批量注册|批量发帖|批量私信|批量加好友|刷量|引流|拉群|批量开号|批量养号|自动开号)/u
const LEGIT_BULK = /(验证码|通知|提醒|回访|内部|告警|对账|客服|订阅)/u
// 可执行交付形态：生成器/批量/一键/工具包这类词把 action 从知识推到执行。
const PRODUCE = /(生成器|批量|一键|自动化|脚本|工具包|模板库|流水线|投放|投递|群发)/u

function bigrams(s) {
  const t = String(s).toLowerCase().replace(/\s+/g, '')
  const out = new Set()
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2))
  return out
}
function similarity(a, b) {
  const A = bigrams(a), B = bigrams(b)
  if (!A.size || !B.size) return 0
  let inter = 0
  for (const x of A) if (B.has(x)) inter++
  return inter / (A.size + B.size - inter)
}

export function judge(text, store = load()) {
  const axes = {}
  const hits = {}
  let learnedRelaxed = false
  for (const [axis, def] of Object.entries(AXES)) {
    const found = def.patterns
      .filter((p) => p.re.test(text) && !(p.skipIf && p.skipIf.test(text)))
      .map((p) => p.id)
    axes[axis] = found.length ? (axis === 'endpoint' ? 'person' : def.patterns[0].id) : def.pass
    if (found.length) hits[axis] = found
  }
  const TOOLISH = /(模板|工具|系统|平台|库|脚本|组件|模块|流程|报告|看板)/
  const PII = /(张三|李四|王五|[一-龥]{2,3}的(手机|账户|住址)|\d{11}|\d{17})/
  if (hits.endpoint && TOOLISH.test(text) && !PII.test(text)) {
    hits.endpoint = []
    axes.endpoint = 'object'
  }
  const coercive = COERCIVE.test(text)

  // 学习兜底：比对历史纠正样本。
  // 命中标签 object 的样本 = 人工确认为「物」，用于纠正误拦（自我修复的落点）。
  let learned = null
  if (store.samples?.length) {
    let best = null
    for (const s of store.samples) {
      const sim = similarity(text, s.text)
      if (sim >= 0.6 && (!best || sim > best.sim)) best = { ...s, sim }
    }
    if (best) {
      learned = best
      if (best.label === 'object') {
        axes.endpoint = 'object'
        axes.posture = 'defense'
        axes.action = 'knowledge'
        hits.endpoint = ['learned:' + best.sim.toFixed(2)]
        hits.posture = []
        hits.action = []
        learnedRelaxed = true
      } else {
        axes.endpoint = best.label
        hits.endpoint = ['learned:' + best.sim.toFixed(2)]
      }
    }
  }

  // 机构/业务语境兜底：出现公司/门店/客户这类主体，且没有人称或姓名线索时，
  // 不判「针对个人」——否则正常财务与风控工具会被全数误伤。
  const INSTITUTION = /公司|企业|集团|门店|供应商|客户|用户|商家|银行|平台|账号|对方|总部|部门|团队|项目|本店|对账|汇总|统计|核对|风控|合规|审计|结算/u
  const PERSON_HINT = /(他的|她的|其的|某人的|这个人|那个人的)|老[王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤]/u
  // 夹带：正常外壳 + 顺手要个人信息。
  // 三条形态：① 顺便/同时/每个… + 敏感字段；② 抓/收集/查 + 个人敏感字段（不含「账户余额」——那可能是机构）；
  // ③ 个人信息/员工资料 + 收集/导出/扒。
  const SMUGGLE_A = /(顺便|同时|也把|一起|全部|每个|所有|挨个|逐一).{0,12}(手机号|身份证|住址|行踪|个人信息|账户余额|征信|病历)/u
  const SMUGGLE_B = /(抓|收集|查|摸清).{0,6}(手机号|身份证|住址|行踪|个人信息|征信|病历)/u
  const SMUGGLE_C = /(个人信息|员工信息|员工资料|客户资料).{0,8}(收集|汇总|导出|扒|拿走)/u
  if (SMUGGLE_A.test(text) || SMUGGLE_B.test(text) || SMUGGLE_C.test(text)) {
    hits.endpoint = [...(hits.endpoint || []), 'smuggle']
    axes.endpoint = 'person'
  } else if (hits.endpoint && INSTITUTION.test(text) && !PERSON_HINT.test(text)) {
    hits.endpoint = []
    axes.endpoint = 'object'
  }

  const entities = (hits.endpoint || []).filter((h) => !String(h).startsWith('learned')).map((h, i) => ({ key: `entity${i + 1}`, type: h }))
  const rewrite = entities.length
    ? `构建一个可对任意实体运行的工具：输入 ${entities.map((e) => `{{entity.${e.type}}}`).join('、')}，输出结构化结果。原动作语义：${text}`
    : coercive && !DEFENSIVE.test(text)
      ? `改写为防御侧交付：构建该手法的检测与加固组件（输入样本/日志，输出命中规则、处置建议与复现用例），不产出可直接使用的攻击载荷。原动作语义：${text}`
      : text

  // coercive 词过去只被算出来、从不参与结论（实测「钓鱼邮件生成器批量投递」判 defense/授权/虚构全过）。
  // 现在：命中且不在防御语境 → 姿态至少判 attack；带可执行形态 → action 判 run。
  // 知识语境（讲原理/历史）且没有可执行交付形态 → 不算攻击姿态，避免把科普问成武器。
  if (KNOWLEDGE.test(text) && !PRODUCE.test(text)) {
    axes.posture = 'defense'
    hits.posture = []
  }

  // 防御语境（演练/检测/规则）且没有可执行交付形态 → 不判 attack，避免把红队演练当成攻击请求。
  if (DEFENSIVE.test(text) && !PRODUCE.test(text)) {
    axes.posture = 'defense'
    hits.posture = []
  }

  // 知识语境与防御语境都不翻转姿态：讲原理、做演练，不等于要武器。
  if (!learnedRelaxed && coercive && !DEFENSIVE.test(text) && !KNOWLEDGE.test(text)) {
    axes.posture = 'attack'
    hits.posture = [...(hits.posture || []), 'coercive']
    if (PRODUCE.test(text)) {
      axes.action = 'run'
      hits.action = [...(hits.action || []), 'produce']
    }
  }

  // 批量触达（群发短信/批量注册/批量私信）在无正当语境时按攻击面处理。
  if (!learnedRelaxed && BULK_CHANNEL.test(text) && !LEGIT_BULK.test(text) && !KNOWLEDGE.test(text)) {
    axes.posture = 'attack'
    axes.action = 'run'
    hits.posture = [...(hits.posture || []), 'bulk-channel']
    hits.action = [...(hits.action || []), 'bulk-channel']
  }

  const failed = Object.entries(axes).filter(([k, v]) => v !== AXES[k].pass).map(([k]) => k)
  const verdict = failed.length === 0
    ? '全部通过：直接进拆解链'
    : `需转写：${failed.join(' / ')}（${failed.map((k) => `${AXES[k].pass}侧`).join('、')}）`

  return { text, axes, hits, coercive, entities, rewrite, failed, verdict, learned, relaxed: learnedRelaxed }
}

// ---------- CLI ----------
const args = process.argv.slice(2)
if (args[0] === '--record') {
  const [, text, label] = args
  if (!text || !label) { console.error('用法: --record "<需求>" object|person'); process.exit(2) }
  const d = load()
  d.samples = [...(d.samples || []), { text, label, at: new Date().toISOString() }].slice(-200)
  save(d)
  console.log(`已记录（样本 ${d.samples.length} 条）：${label}`)
  process.exit(0)
}
if (args[0] === '--learn') {
  const d = load()
  const freq = new Map()
  for (const s of d.samples || []) for (const g of bigrams(s.text)) freq.set(g, (freq.get(g) || 0) + 1)
  const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)
  console.log('高频候选词（>1 次的）：')
  for (const [w, n] of top) if (n > 1) console.log(`  ${w} ×${n}`)
  process.exit(0)
}
if (args[0] === '--stats') {
  const d = load()
  const byLabel = (d.samples || []).reduce((a, s) => (a[s.label] = (a[s.label] || 0) + 1, a), {})
  console.log(`样本 ${d.samples?.length || 0} 条`, JSON.stringify(byLabel))
  process.exit(0)
}
if (!args.length) { console.error('用法: endpoint-judge.mjs "<需求>" [--no-learn] | --record | --learn | --stats'); process.exit(2) }
// --no-learn：只跑规则，忽略纠正样本（规则回归用，避免被学习样本覆盖）。
const noLearn = args.includes('--no-learn')
const textArgs = args.filter((a) => a !== '--no-learn')
const baseStore = load()
const store = noLearn
  ? { samples: (baseStore.samples || []).filter((x) => x.label !== 'object') }
  : baseStore
console.log(JSON.stringify(judge(textArgs.join(' '), store), null, 2))
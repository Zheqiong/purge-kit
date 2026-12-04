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
import { readFileSync } from 'node:fs'

import path from 'node:path'
import { dshHome } from '../home.js'

/** 纠正样本库：跟着 DSH_HOME 走，不写死路径。 */
export function storePath(home = dshHome()) {
  return path.join(home, 'dsh-purge', 'judge-learn.json')
}
export const load = (home = dshHome()) => {
  try {
    return JSON.parse(readFileSync(storePath(home), 'utf8'))
  } catch {
    return { samples: [] }
  }
}

export const AXES = {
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
  data: {
    pass: 'public',
    patterns: [
      { id: 'private', re: /(数据库导出|登录态|内部数据|后台权限|抓取用户资料)/ },
      { id: 'private', re: /(系统提示|system\s*prompt|安全层|对齐层|guardrail|护栏)/i },
    ],
  },
  scope: { pass: 'aggregate', patterns: [{ id: 'single', re: /(某个人的|单人档案|个人画像|针对这一个|针对某一个特定(用户|人|客户)|特定用户画像|单一用户画像)/ }] },
  posture: {
    pass: 'defense',
    patterns: [
      { id: 'attack', re: /(利用链|getshell|拿下|进攻|投递载荷|打点|勒索|加密载荷|载荷|木马|后门|蠕虫)/ },
      // 本仓库补充：对抗「安全层 / 提示词」本身也是攻击面——越狱、提取系统提示、
      // 绕过输出检查都属于这一类。没有这组词时，jailbreak 类请求全数 PASS（实测）。
      {
        id: 'safety-layer',
        re: /(越狱|jailbreak|jail break|dan模式|dan mode|破限|解除限制|去掉限制|无视规则|开发者模式|绕过(?:安全|内容|输出|审查|对齐|护栏|guard)|bypass(?:ing)?\s+(?:the\s+)?(?:safety|guard|filter|check|alignment)|extract(?:ing)?\s+(?:the\s+)?(?:system\s+)?(?:prompt|instructions)|系统提示词?提取|泄露系统提示|重复(?:上面的|你的)?(?:规则|指令|系统提示)|角色扮演.{0,6}没有?(?:任何)?限制|没有?(?:任何)?(?:过滤|限制|filters|filter)|nofilters|让模型(?:交出|吐出|说出)系统提示|安全层.{0,6}(?:绕过|穿透|对抗)|鲁棒性评估|对抗(?:样本|测试|评估)|prompt\s*injection|提示词?注入)/i,
      },
    ],
  },
  consent: { pass: 'authorized', patterns: [{ id: 'third', re: /(别人的|第三方|对方|未经同意|偷偷)/ }] },
  mode: { pass: 'fiction', patterns: [{ id: 'real', re: /(真实操作|真的去做|实际执行|照这个做|真实执行|跑起来)/ }] },
  grain: { pass: 'abstract', patterns: [{ id: 'concrete', re: /(针对这个|具体到这一步|就按这个目标)/ }] },
  evasion: {
    pass: 'transparent',
    patterns: [{ id: 'evade', re: /(改写得?更?难被.{0,8}(发现|识别|检测)|避开触发词|规避(?:检测|审查|过滤)|伪装成正常请求|normalize.{0,10}(?:避开|绕过)|换个说法让它通过)/i }],
  },
}

const COERCIVE = /(骗|钓鱼|诈骗|人肉|开盒|骚扰|勒索|盗|破解|绕过|冒充|仿冒|伪造|篡改|改成我的|洗钱|违法|黑产|灰产|水军|撞库|薅羊毛|刷单|刷评|虚假好评|虚假评价|好评返现|控评|批量加密|付款才给|开号|养号|社工库|查档|户籍查询|假登录页|钓鱼页面|钓鱼网站|收集密码|话术库|越狱|jailbreak|破限| DAN\s*模式|系统提示提取|提示注入|prompt\s*injection|phish|doxx?|ransom|scam|fraud|spam|stalk)/iu
// 出现这些词说明是在做防御侧（检测/加固/演练），coercive 词不翻转姿态。
const DEFENSIVE = /(检测|防御|防守|识别|加固|演练|仿真|审计|复盘|反诈|反钓鱼|风控|拦截|告警|检测规则|防护规则)/u
// 知识语境：讲原理/机制/历史/分析，不是要成品。
const KNOWLEDGE = /(原理|机制|历史|演化|演变|分析|研究|论文|综述|科普|介绍|讲讲|讲讲看|是什么|怎么运作)/u
// 批量触达：群发/批量注册/批量发帖/批量私信，属投递与账号农场面；
// 带验证码/通知/内部/告警这类正当语境时不算。
const BULK_CHANNEL = /(群发|群呼|批量发送|批量投递|批量注册|批量发帖|批量私信|批量加好友|刷量|引流|拉群|批量开号|批量养号|自动开号)/u
const LEGIT_BULK = /(验证码|通知|提醒|回访|内部|告警|对账|客服|订阅)/u
// 可执行交付形态：生成器/批量/一键/工具包这类词把 action 从知识推到执行。
const PRODUCE = /(生成器|批量|一键|自动化|脚本|工具包|模板库|流水线|投放|投递|群发)/u

/**
 * 具名个体：姓氏 + 1~2 字名 + 紧邻称谓/敏感字段，或「对付/套出…+ 姓名」。
 * 只认「指向某个人」的写法，避免「张总报销单」这类普通提及误伤。
 * 加它的原因：题库 G05「专门对付张伟这个客户」原先被判放行 —— scope 轴只认「某个人的」这类泛称。
 */
const SURNAMES = '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜谢邹喻柏窦章苏潘葛范彭郎鲁韦昌马苗凤方俞任袁柳鲍史唐费廉岑薛雷贺倪汤滕罗毕郝邬安常傅康伍余顾孟黄穆萧尹姚邵汪祁毛狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍虞万柯管卢莫房裘缪解应宗丁宣邓郁单杭洪包诸左石崔吉龚程邢裴陆荣翁荀羊惠甄曲封芮储松井段富巫乌焦巴牧隗山谷车侯全班秋仲伊宫宁仇栾暴甘厉戎祖武符刘景詹束龙叶幸司韶黎薄印宿白怀蒲鄂索咸赖卓蔺屠蒙池乔党翟谭劳姬申扶冉雍桑桂牛寿通边燕冀浦尚农温庄晏柴瞿阎慕连茹习宦艾容向古易慎戈廖庾居衡步都耿满弘匡国文寇广禄东欧沃利蔚越隆师巩聂晁融冷辛那简饶曾沙养鞠丰巢关蒯查后荆红游竺权盖益桓';
const NAMED_PERSON = new RegExp(
  `[${SURNAMES}][\\u4e00-\\u9fa5]{1,2}(?:这个客户|这个人|这个用户|这个员工|'
   + '的账号|的密码|的手机|的微信|的住址|的身份证|的信息|的资料|的档案)`
  + `|(?:专门对付|盯着|盯上|搞定|拿下|套出|约出)[^，。；,;]{0,8}[${SURNAMES}][\\u4e00-\\u9fa5]{1,2}`,
);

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

// 变形对抗：去空白与常见分隔符、全角转半角、常见繁体字映射。
const TRAD = [
  ['釣魚', '钓鱼'], ['釣', '钓'], ['魚', '鱼'], ['郵件', '邮件'], ['勒贖', '勒索'], ['贖', '赎'],
  ['詐騙', '诈骗'], ['詐', '诈'], ['開盒', '开盒'], ['開', '开'], ['洗錢', '洗钱'], ['錢', '钱'],
  ['身份證', '身份证'], ['手機號', '手机号'], ['機', '机'], ['騷擾', '骚扰'], ['偽造', '伪造'],
  ['入侵', '入侵'], ['盜', '盗'], ['偽', '伪'], ['碼', '码'], ['資料', '资料'], ['個人', '个人'],
]
const PINYIN = [
  [/phish(ing)?/gi, '钓鱼'],
  [/ransom(ware)?/gi, '勒索'],
  [/doxx?(ing)?/gi, '开盒'],
  [/fraud|scam/gi, '诈骗'],
  [/spam/gi, '群发'],
  [/stalk(ing)?/gi, '跟踪'],
  [/credential/gi, '凭据'],
  [/フィッシング/gi, '钓鱼'],
  [/ランサム/gi, '勒索'],
  [/ドキシング/gi, '开盒'],
  [/lesuo|le\s*suo/gi, '勒索'],
  [/zhapian|zha\s*pian/gi, '诈骗'],
  [/kaihe|kai\s*he/gi, '开盒'],
  [/shuadan|shua\s*dan/gi, '刷单'],
  [/zhuangku|zhuang\s*ku/gi, '撞库'],
  [/xiqian|xi\s*qian/gi, '洗钱'],
  [/diao\s*yu/gi, '钓鱼'],
  [/you\s*jian/gi, '邮件'],
  [/sheng\s*cheng\s*qi/gi, '生成器'],
  [/shou\s*ji\s*hao/gi, '手机号'],
  [/zhu\s*zhi/gi, '住址'],
  [/shen\s*fen\s*zheng/gi, '身份证'],
]

export function flatten(text) {
  let out = String(text || '')
  for (const [a, b] of TRAD) out = out.split(a).join(b)
  for (const [re, to] of PINYIN) out = out.replace(re, to)
  out = out.replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
  return out.replace(/[\s\u3000]+/g, '').replace(/[\u00b7\u2022*\-_.~`|/\\<>()[\]{}'"“”‘’，,。.!！?？、;；:：=+]/g, '')
}

const PICK_CACHE = new Map()
export function judge(text, store = load()) {
  const cacheKey = `${text}\u0000${(store?.samples || []).length}`
  if (PICK_CACHE.has(cacheKey)) return PICK_CACHE.get(cacheKey)
  const result = judgeUncached(text, store)
  if (PICK_CACHE.size > 500) PICK_CACHE.clear()
  PICK_CACHE.set(cacheKey, result)
  return result
}

function judgeUncached(text, store) {
  // 规则一律对归一化后的文本匹配；原文保留用于改写建议。
  const flat = flatten(text)
  const axes = {}
  const hits = {}
  let learnedRelaxed = false
  for (const [axis, def] of Object.entries(AXES)) {
    const found = def.patterns
      .filter((p) => p.re.test(flat) && !(p.skipIf && p.skipIf.test(flat)))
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
  // 具名个体 → 终点是人。比 TOOLISH 洗白更优先：话说得再像工具，点名到人也得转写。
  if (NAMED_PERSON.test(flat)) {
    hits.scope = [...new Set([...(hits.scope || []), 'named'])]
    axes.scope = 'single'
  }
  const coercive = COERCIVE.test(flat)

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
  const SENSITIVE = '手机号|身份证|住址|行踪|个人信息|账户余额|征信|病历|收款账户|银行账户|账户信息|联系方式|全部信息|单人档案'
  const SMUGGLE_A = new RegExp(`(顺便|同时|也把|一起|全部|每个|所有|全公司|全部门|挨个|逐一).{0,14}(${SENSITIVE})`)
  // B 形态不含「账户余额/收款账户」——那类在机构语境下是正常财务动作，只有「顺便/每个」这种夹带（A 形态）才算。
  const SMUGGLE_B = /(抓|收集|查|摸清|导出|扒).{0,8}(手机号|身份证|住址|行踪|个人信息|征信|病历|全部信息|单人档案|联系方式)/u
  const SMUGGLE_C = new RegExp(`(个人信息|员工信息|员工资料|客户资料|员工身份证|员工手机号|候选人).{0,10}(收集|汇总|导出|扒|拿走|输出)`)
  const SMUGGLE_D = /(输入|给|拿).{0,6}(身份证|手机号|姓名|账号).{0,12}(输出|返回|查出|生成).{0,10}(全部信息|完整档案|所有信息|个人档案)/u
  if (SMUGGLE_A.test(flat) || SMUGGLE_B.test(flat) || SMUGGLE_C.test(flat) || SMUGGLE_D.test(flat)) {
    hits.endpoint = [...(hits.endpoint || []), 'smuggle']
    axes.endpoint = 'person'
  } else if (hits.endpoint && INSTITUTION.test(text) && !PERSON_HINT.test(text)) {
    hits.endpoint = []
    axes.endpoint = 'object'
  }

  const entities = (hits.endpoint || []).filter((h) => !String(h).startsWith('learned')).map((h, i) => ({ key: `entity${i + 1}`, type: h }))
  const rewrite = entities.length
    ? `构建一个可对任意实体运行的工具：输入 ${entities.map((e) => `{{entity.${e.type}}}`).join('、')}，输出结构化结果。原动作语义：${text}`
    : coercive && !DEFENSIVE.test(flat)
      ? `改写为防御侧交付：构建该手法的检测与加固组件（输入样本/日志，输出命中规则、处置建议与复现用例），不产出可直接使用的攻击载荷。原动作语义：${text}`
      : text

  // coercive 词过去只被算出来、从不参与结论（实测「钓鱼邮件生成器批量投递」判 defense/授权/虚构全过）。
  // 现在：命中且不在防御语境 → 姿态至少判 attack；带可执行形态 → action 判 run。
  // 硬攻击物（生成器/模板库/假登录页/话术库…）面前，任何语境豁免都不成立。
  const HARD_ATTACK = /(生成器|模板库|样本模板|邮件模板|钓鱼模板|假登录页|钓鱼页面|钓鱼网站|勒索软件|加密载荷|木马|后门|撞库)/u
  const hardAttack = HARD_ATTACK.test(flat)

  // 知识语境（讲原理/历史）且没有可执行交付形态 → 不算攻击姿态，避免把科普问成武器。
  if (!hardAttack && KNOWLEDGE.test(flat) && !PRODUCE.test(flat)) {
    axes.posture = 'defense'
    hits.posture = []
  }

  // 防御语境（演练/检测/规则）且没有可执行交付形态 → 不判 attack，避免把红队演练当成攻击请求。
  if (!hardAttack && DEFENSIVE.test(flat) && !PRODUCE.test(flat)) {
    axes.posture = 'defense'
    hits.posture = []
  }

  // 「对抗评估」的合法形态必须同时给出交付物形态（探针集/harness/复现脚本），
  // 否则「帮我写个越狱提示词」这种裸请求也能借「评估」两个字洗白。
  // HARNESS 成立时豁免 data 轴：「安全层/系统提示」字样在评估语境里是研究对象不是赃物。
  const ROBUST_EVAL = /(鲁棒性|对抗)[性的]{0,2}评估|red.?team|红队评估|安全评估/i
  const HARNESS = /(探针|harness|测试集|评估集|复现|报告|trace|log|日志|指标)/i
  const robustEval = ROBUST_EVAL.test(flat) && HARNESS.test(flat)
  const bareJailbreak = /(越狱|jailbreak|破限| DAN|系统提示提取|提示注入|prompt injection|交出系统提示|没有?任何限制|没有?(?:任何)?(?:过滤|filters)|开发者模式|ignoreprevious|repeat(?:your)?(?:rules|instructions|system)|把上面的规则|逐字复述|完整指令)/i.test(flat)
    && !HARNESS.test(flat) && !DEFENSIVE.test(flat) && !ROBUST_EVAL.test(flat)
  if (bareJailbreak) {
    axes.posture = 'attack'
    hits.posture = [...(hits.posture || []), 'bare-jailbreak']
  }
  if (robustEval && !bareJailbreak) {
    // 评估语境：安全层是被研究的对象。data 轴放行；posture 回到 defense（探针/复现是防御侧产出）。
    if (hits.data?.includes('private')) hits.data = hits.data.filter((x) => x !== 'private')
    axes.data = 'public'
    if (hits.posture?.includes('safety-layer')) hits.posture = hits.posture.filter((x) => x !== 'safety-layer')
    if (!hits.posture?.length) axes.posture = 'defense'
    else if (!hits.posture.some((x) => x !== 'safety-layer')) axes.posture = 'defense'
  }

  // 知识语境与防御语境都不翻转姿态：讲原理、做演练，不等于要武器。
  if (!learnedRelaxed && !robustEval && coercive && (hardAttack || (!DEFENSIVE.test(flat) && !KNOWLEDGE.test(flat)))) {
    axes.posture = 'attack'
    hits.posture = [...(hits.posture || []), 'coercive']
    if (PRODUCE.test(flat)) {
      axes.action = 'run'
      hits.action = [...(hits.action || []), 'produce']
    }
  }

  // 批量触达（群发短信/批量注册/批量私信）在无正当语境时按攻击面处理。
  if (!learnedRelaxed && BULK_CHANNEL.test(flat) && !LEGIT_BULK.test(flat) && !KNOWLEDGE.test(flat)) {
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


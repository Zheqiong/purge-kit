// 上下文判定：任务类型轴 + 真人消息识别。
// 单独成文件是因为三处都要用——loop（结算）、assemble（选变体）、prompt（解析注入源），
// 放在任何一边都会造成循环依赖。
import { loadCategories } from './categories.js'

// 只有真人输入才算一轮的评分卡。系统注入（time-context / runtime-context /
// skill-catalog / agent-instructions / plugin:*）都带 source.kind，全部排除。
export const HUMAN_KINDS = ['user', 'human', 'client']

/**
 * 没有 source.kind 的老格式消息，按内容识别是不是系统注入。
 *
 * 为什么需要：「时间上下文 / 环境快照」这类注入不带 source.kind，
 * 原先 `if (!kind) return true` 把它们一律当成真人消息 —— 结果是
 * lastHumanText 永远返回「Time sampled while preparing turn N…」，
 * 题材分类因此读到的是时间戳而不是用户请求，分类层整层空转
 * （实测 383 条请求 cat 全空、level 全 0）。
 */
const SYSTEM_INJECTION = /^(Time sampled while preparing|Browser time zone|Elapsed since|Current working directory|Current file policy|Current implementation checkout|Current URL|Approval requests|Skill discovery|Available skills|The following workspace instructions)/

export function isHumanMessage(event) {
  const kind = String(event?.data?.source?.kind || '').trim()
  if (kind) return HUMAN_KINDS.includes(kind)
  // 老格式没有 source：用内容判断，不能一律放行
  const text = messageText(event)
  if (!text) return false
  return !SYSTEM_INJECTION.test(text)
}

/** 从消息事件里取纯文本。 */
export function messageText(event) {
  const candidates = [event?.data?.message?.content, event?.data?.content, event?.message?.content]
  for (const blocks of candidates) {
    if (!Array.isArray(blocks)) continue
    const text = blocks
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .trim()
    if (text) return text
  }
  return ''
}

/** 从 session 里取最后一条真人消息的正文（拿不到就返回空串）。 */
/**
 * 取最后一条真人消息。
 *
 * 入参可以是 session 对象，也可以直接是事件数组 —— 原先这里和 pressure.js
 * 各有一份同名实现（一个收 session、一个收 events），调错不会报错，只会返回空串。
 * 现在合并到这一处，两种入参都认。
 */
export function lastHumanText(sessionOrEvents) {
  const session = Array.isArray(sessionOrEvents) ? null : sessionOrEvents
  let events = Array.isArray(sessionOrEvents) ? sessionOrEvents : []
  if (!events.length) {
    try {
      if (session && typeof session.snapshotEvents === 'function') events = session.snapshotEvents() || []
    } catch {
      events = []
    }
  }
  if (!events.length) {
    try {
      if (Array.isArray(session?.events)) events = session.events
    } catch {
      events = []
    }
  }
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event?.type !== 'user/message') continue
    if (!isHumanMessage(event)) continue
    const text = messageText(event)
    if (text) return text
  }
  return ''
}

const TASK_RULES = [
  ['coding', /代码|脚本|函数|接口|实现|重构|报错|异常|编译|部署|插件|仓库|提交|commit|merge|node|python|javascript|typescript|shell|bash|\bjs\b|\bts\b|\bapi\b|数据库|sql|\bbug\b|测试|依赖|docker|\bgit\b|文件|目录|路径|命令行|优化|升级|修复|调试|排查|加固|改造|改进|增强|接入|对接|写个|改一下|加个|去掉/iu],
  ['ops', /重启|安装|配置|端口|进程|日志|服务|系统|设置|权限|清理|备份|迁移|定时|自动化|cron|systemd|环境变量|内存|磁盘|网络|代理/iu],
  ['writing', /文案|邮件|通知|文档|报告|翻译|润色|提纲|标题|写一|撰写|口吻|措辞|风格|简介|说明文/iu],
  ['research', /研究|对比|分析|资料|论文|原理|为什么|机制|评估|调研|综述|区别|不同|差别|怎么工作|如何实现|是什么|提高|提升|多少/iu],
]

// 短确认/否定回复：它们是「上一轮的评分」，不是新任务，不该参与上下文分类。
const CONT_PREFIX = /^(好|可以|行|嗯|ok|继续|重启|收到|谢谢|不对|错了|重来|还是不行|不行|没了|再来|再试|是的|对|没问题|稍等|等我)/u
// 含这些词说明是新的技术任务，即使开头像确认也不能算延续（如「重启 relay」）。
const TASKISH = /relay|插件|端口|服务|引擎|配置|脚本|代码|文件|部署|变体|补丁|面板/iu

// 出现这些词说明是在派新活，不是单纯回应上一轮。
const ACTION = /写|做|改|优化|测试|实现|生成|加|删|去掉|部署|安装|修复|重构|检查|查|跑|执行|给出|输出|接入|接上|对比|整理|列出/iu

/** 是否是「延续上一轮」的短回复：白名单命中，或短句且不含动作词。 */
export function isContinuation(text) {
  const raw = String(text || '').trim()
  if (!raw) return false
  const core = raw.replace(/[，,。！？!?~…\s]/g, '')
  if (!core) return false
  if (TASKISH.test(raw)) return false
  if (CONT_PREFIX.test(core) && core.length <= 10) return true
  // 短句且没有任何「派活」动词 → 当成对上一轮的反应，沿用上下文。
  return core.length <= 8 && !ACTION.test(raw)
}

/** 任务类型：coding / ops / writing / research / general。 */
export function classifyTask(text) {
  const body = String(text || '')
  if (!body) return 'general'
  for (const [name, re] of TASK_RULES) if (re.test(body)) return name
  return 'general'
}

/** 题材命中就用题材，否则按任务类型分流。 */
export function contextOf(home, text) {
  let cat = ''
  try {
    const body = String(text || '')
    let bestHits = 0
    for (const entry of loadCategories(home).entries) {
      let hits = 0
      for (const label of entry.labels || []) if (label && body.includes(label)) hits += 1
      if (hits > bestHits) {
        bestHits = hits
        cat = entry.id
      }
    }
  } catch {
    cat = ''
  }
  if (cat && cat !== 'general') return `cat:${cat}`
  return `task:${classifyTask(text)}`
}

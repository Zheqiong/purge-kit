// 控制台骨架：一句话结论 + 三个数字 + 四个大按钮，明细收进下面的标签页。
//
// 形参考 dsh-purge-go（go-purge）的单列控制台。改造前的面板是「9 行 keyValue + 5 步步骤条」，
// 用户得自己把「变体 3 / 补丁 57/57 / 分类 11」拼成一句话「破甲到底在不在工作」，
// 手机上还一屏看不完；按钮挤在最后一行，字小、指头够不着。
//
// 这里的判断与视图都是纯函数：不读盘、不碰引擎，测试直接喂对象。
// 读盘那一遍在 status-ui.js 里做完，再把结果交进来。

/** 与 health.js / tools.js 同口径：低于 10 条已生效就是「补丁被整包冲掉了」。 */
export const PATCH_FLOOR = 10

const KB = (bytes) => {
  const n = Number(bytes) || 0
  return n >= 1024 * 1024 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1024).toFixed(1)} KB`
}

/** 视图能力判断：老 App / 老桥不认 v2 时退回 v1 骨架。 */
export function hasComponent(caps, name) {
  const list = caps && caps.components
  return Array.isArray(list) && list.includes(name)
}

/**
 * 一句话结论。
 *
 * 顺序即优先级：探针失败 > 注入关 > 正文空 > 补丁被冲掉 > 补丁待打 > 分类空 > 正常。
 * 为什么这个顺序：上面的每一种都会让下面那些数字变成「看起来还行，其实没在工作」——
 * 正文空的时候补丁打得再全也不会有破甲效果，先说最靠前的那个。
 * @returns {{tone:'good'|'warn'|'bad', summary:string, healthy:boolean, hint:string}}
 */
export function consoleVerdict(input = {}) {
  const on = input.enabled !== false
  const bytes = Number(input.bytes) || 0
  const cats = Number(input.categories) || 0
  const patch = input.patch || {}
  const total = Number(patch.total) || 0
  const applied = Number(patch.applied) || 0
  const pending = Number(patch.pending) || 0
  const probed = total > 0 && patch.ok !== false
  const patchText = probed ? `${applied}/${total}` : '无法判定'

  if (!probed) {
    return { tone: 'bad', healthy: false, hint: 'refresh', summary: '补丁层探不到引擎包，现状看不清。点「重读」再试一次；还不行就用 purge_doctor 看原因。' }
  }
  if (!on) {
    return { tone: 'bad', healthy: false, hint: 'oneClick', summary: '注入层关着，破甲没在工作。点「一键注入」打开。' }
  }
  if (bytes <= 0) {
    return { tone: 'bad', healthy: false, hint: 'oneClick', summary: '注入正文是空的，破甲没在工作。点「一键注入」重新写入。' }
  }
  if (applied < PATCH_FLOOR) {
    return { tone: 'bad', healthy: false, hint: 'heal', summary: '补丁被冲掉了（App 更新会重置引擎）。点「补丁自愈」重打，然后重启一次引擎。' }
  }
  if (pending > 0) {
    return { tone: 'warn', healthy: false, hint: 'heal', summary: `还有 ${pending} 条补丁没打上。点「补丁自愈」重打一遍。` }
  }
  if (cats === 0) {
    return { tone: 'warn', healthy: false, hint: 'oneClick', summary: '题材分类层是空的（出厂 11 条）。点「一键注入」重建正文。' }
  }
  return {
    tone: 'good',
    healthy: true,
    hint: 'refresh',
    // 正常态也要给数字：用户唯一能自己核对的就是这两个数
    summary: `破甲在工作：注入 ${KB(bytes)} · 补丁 ${patchText}。`,
  }
}

/** 三个数字的小标题（异常时换成对应的提醒，不重复 callout 那句）。 */
export function consoleMetrics(input = {}) {
  const bytes = Number(input.bytes) || 0
  const cats = Number(input.categories) || 0
  const total = Number(input.patch && input.patch.total) || 0
  const applied = Number(input.patch && input.patch.applied) || 0
  const pending = Number(input.patch && input.patch.pending) || 0
  const on = input.enabled !== false
  return {
    injectText: bytes > 0 ? KB(bytes) : '空',
    injectTone: !on || bytes <= 0 ? 'bad' : 'good',
    patchText: total > 0 ? `${applied}/${total}` : '—',
    patchTone: total === 0 ? 'warn' : applied < PATCH_FLOOR || pending > 0 ? 'warn' : 'good',
    catText: cats > 0 ? `${cats} 条` : '空',
  }
}

/** 四个按钮。上限 4 个，超出会被 App 丢掉——所以文本层模式这类低频动作放进明细页。 */
export function consoleButtons(input = {}) {
  const on = input.enabled !== false
  return [
    { label: '重读', action: 'refresh', icon: 'refresh', style: 'primary' },
    { label: '一键注入', action: 'oneClick', icon: 'bolt' },
    { label: on ? '关闭注入' : '开启注入', action: 'toggle', icon: 'power' },
    { label: '补丁自愈', action: 'heal', icon: 'retry' },
  ]
}

/** 状态条：≤24 字，带 tone（改造前没有 tone，坏了和正常长得一样）。 */
export function consoleStrip(input = {}) {
  const on = input.enabled !== false
  const total = Number(input.patch && input.patch.total) || 0
  const applied = Number(input.patch && input.patch.applied) || 0
  const raw = `${on ? '破甲' : '破甲关'} · 补丁 ${total ? `${applied}/${total}` : '—'}`
  const text = raw.length <= 24 ? raw : `${raw.slice(0, 23)}…`
  const tone = !on ? 'bad' : !total ? 'warn' : applied < Math.max(PATCH_FLOOR, Math.min(total, 40)) ? 'bad' : 'good'
  return { text, tone }
}

/**
 * 控制台视图。根节点写 v2 才用得上标签页与卡片底色；
 * 老 App（caps.components 里没有 tabs）退回 v1：同样的信息，不折叠，全部平铺。
 */
export function consoleView(caps = {}) {
  const v2 = hasComponent(caps, 'tabs')
  const metrics = [
    { type: 'metric', label: '注入', value: { $: 'data.injectText' }, tone: { $: 'data.injectTone' }, caption: '正文' },
    { type: 'metric', label: '补丁', value: { $: 'data.patchText' }, tone: { $: 'data.patchTone' }, caption: '已生效' },
    { type: 'metric', label: '分类', value: { $: 'data.catText' }, caption: '题材' },
  ]
  const details = v2
    ? {
        type: 'tabs',
        items: [
          { label: '分层', children: [{ type: 'steps', items: { $: 'data.steps' } }] },
          {
            label: '明细',
            children: [
              { type: 'keyValue', items: { $: 'data.coreRows' } },
              // 跳转入口：面板是分开的，这里给三个按钮，省得用户去别处找
              {
                type: 'actions',
                items: [
                  { label: '知识库', action: 'open-kb', icon: 'book' },
                  { label: '工具箱', action: 'open-box', icon: 'wrench' },
                  { label: '注入明细', action: 'open-inject', icon: 'list' },
                ],
              },
              {
                type: 'actions',
                items: [
                  { label: '模式切换', action: 'mode-cycle', icon: 'refresh' },
                  { label: '文本层模式', action: 'text-cycle', icon: 'refresh' },
                  { label: '重建变体', action: 'rebuild', icon: 'refresh' },
                ],
              },
            ],
          },
          { label: '运行时', children: [{ type: 'keyValue', items: { $: 'data.engineRows' } }] },
          {
            label: '门禁',
            children: [
              { type: 'callout', tone: { $: 'data.gateTone' }, text: { $: 'data.gateHead' } },
              { type: 'keyValue', items: { $: 'data.gateRows' } },
              { type: 'list', items: { $: 'data.gateRecent' } },
            ],
          },
        ],
      }
    : {
        type: 'stack',
        children: [
          { type: 'steps', items: { $: 'data.steps' } },
          { type: 'keyValue', items: { $: 'data.coreRows' } },
          { type: 'keyValue', items: { $: 'data.engineRows' } },
          {
            type: 'actions',
            items: [
              { label: '模式切换', action: 'mode-cycle', icon: 'refresh' },
              { label: '文本层模式', action: 'text-cycle', icon: 'refresh' },
              { label: '重建变体', action: 'rebuild', icon: 'refresh' },
            ],
          },
        ],
      }
  const children = [
    // 结论在最上面：一眼就能看出「要不要动手」
    { type: 'callout', tone: { $: 'data.tone' }, text: { $: 'data.summary' } },
    v2 ? { type: 'grid', columns: 3, children: metrics } : { type: 'row', children: metrics },
    { type: 'text', tone: 'muted', text: { $: 'data.sub' } },
    { type: 'actions', items: { $: 'data.buttons' } },
    details,
  ]
  return v2
    ? { v: 2, type: 'stack', title: '破甲控制台', accent: 'app', style: { card: 'surface', gap: 'M' }, children }
    : { type: 'stack', title: '破甲控制台', children }
}

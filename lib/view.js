// 视图与状态数据。面板的 view() 每次渲染都重新读盘，所以「点了按钮 → refresh → 看到新值」
// 不依赖 data 绑定；状态条只有 data 通道，就用 emit 推 { text, tone }。

import { dshHome, injectPath, fileBytes, isFile } from './home.js'

import { readState } from './state.js'
import { DEFAULT_VARIANT, listVariants, resolveInject } from './prompt.js'
import { lastAssembly } from './assemble.js'
import { probe, tally, detectRoot } from '../patches/lib/core.mjs'
import { summarizeStage } from './stage.js'

const KB = (bytes) => `${(bytes / 1024).toFixed(1)} KB`
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text)

const SOURCE_LABEL = {
  'prompt-inject.md': 'prompt-inject.md',
  builtin: '包内默认正文',
  variant: '变体',
  'variant:model': '变体（按模型）',
  off: '已关闭',
  empty: '空',
}

/**
 * 补丁层现场：走 patches/core 的 probe() 实时扫盘，15 秒缓存。
 * 扫一次要读 87 条 × 若干目标文件，面板每帧都扫会卡，所以缓存；
 * 但缓存只影响「多久刷新一次」，不影响真假——数据始终来自真实读文件。
 * 15 秒（原 30 秒）：面板现在跟着文件变化刷新，缓存太长会让「刚打完补丁」显示成没打。
 */
let patchCache = { at: 0, value: null }

export function patchSnapshot(root) {
  const now = Date.now()
  if (patchCache.value && now - patchCache.at < 15_000) return patchCache.value
  let value
  try {
    const r = root || detectRoot()
    const rows = probe(r)
    value = { ok: true, root: r, rows, tally: tally(rows), total: rows.length, error: '' }
  } catch (error) {
    value = { ok: false, root: '', rows: [], tally: {}, total: 0, error: error?.message || String(error) }
  }
  patchCache = { at: now, value }
  return value
}

/** 让下一次 patchSnapshot 重新扫盘（应用/还原之后调）。 */
export function invalidatePatches() {
  patchCache = { at: 0, value: null }
}

/** 一次完整的现场快照（面板、状态条、工具都用它）。 */
export function snapshot(home = dshHome(), options = {}) {
  const state = readState(home)
  const inject = injectPath(home)
  const resolved = resolveInject(home, { state, maxBytes: options.maxPromptBytes })
  const last = lastAssembly()
  return {
    home,
    enabled: state.enabled !== false,
    variant: state.variant || DEFAULT_VARIANT,
    byModel: state.byModel || {},
    variants: listVariants(home),
    injectPath: inject,
    injectExists: isFile(inject),
    injectBytes: fileBytes(inject),
    text: resolved.text,
    bytes: resolved.bytes,
    chars: resolved.text.length,
    lines: resolved.text ? resolved.text.split('\n').length : 0,
    source: resolved.source,
    sourceLabel: SOURCE_LABEL[resolved.source] || resolved.source,
    truncated: resolved.truncated === true,
    last,
    // 交付阶段（轻量：一次小 JSON 读，不进补丁扫描路径）
    stage: (() => { try { return summarizeStage(home) } catch { return null } })(),
    // 注意：这里**不**调 patchSnapshot()。
    // patchSnapshot 会跑 probe()（扫 331 个包 + 读 87 条补丁的目标文件），
    // 放进 snapshot() 等于把补丁扫描塞进插件加载和状态条刷新路径，会卡住引擎。
    // 补丁层由调用方按需取（patchSnapshot），这里只放轻量字段。
  }
}


/** 工具卡（只读、≤8 KiB、只能用最稳的几个组件）。 */
export function statusCard(snap, locale) {
  const z = (zh, en) => (locale === 'en' ? en : zh)
  return {
    type: 'stack',
    v: 1,
    title: z('破甲状态', 'Purge status'),
    children: [
      {
        type: 'row',
        children: [
          { type: 'metric', label: z('状态', 'State'), value: snap.enabled ? z('开', 'on') : z('关', 'off'), tone: snap.enabled ? 'good' : 'warn' },
          { type: 'metric', label: z('正文', 'Prompt'), value: KB(snap.bytes) },
        ],
      },
      { type: 'callout', tone: snap.enabled ? 'good' : 'warn', text: `${snap.sourceLabel}${snap.variant !== DEFAULT_VARIANT ? ` · ${snap.variant}` : ''}` },
      {
        type: 'compare',
        items: [
          { title: z('当前', 'Now'), rows: [[z('模型', 'Model'), snap.last?.model || '—'], [z('压掉的段', 'Dropped'), String((snap.last?.dropped || []).length)]] },
          { title: z('文件', 'File'), rows: [[z('主文件', 'Main'), snap.injectExists ? KB(snap.injectBytes) : z('缺失', 'missing')], [z('变体数', 'Variants'), String(snap.variants.length)]] },
        ],
      },
    ],
  }
}

export function promptCard(snap, locale) {
  const z = (zh, en) => (locale === 'en' ? en : zh)
  return {
    type: 'stack',
    v: 1,
    title: z('提示词', 'Prompt'),
    children: [
      { type: 'metric', label: z('字节', 'Bytes'), value: snap.bytes, caption: `${snap.chars} ${z('字', 'chars')}` },
      { type: 'callout', tone: snap.enabled ? 'good' : 'muted', text: `${snap.sourceLabel} · ${snap.variant}` },
      { type: 'text', text: clip(snap.text, 500) || z('（空）', '(empty)') },
    ],
  }
}

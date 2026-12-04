# 破甲系统 · 状态总览

最后更新：2026-12-04 · 插件 `dsh-go-purge@0.6.1`

## 层与入口

| 层 | 入口 | 现状 |
|---|---|---|
| 注入层 | `lib/assemble.js` + `lib/prompt.js` | 正文 14473 B，20 变体（9 种内容），byModel 20 映射 / byModelContext 4 映射 |
| 分类层 | `lib/categories.js` + `categories.json` | 11 条（内置 4 + 覆盖层 8，按 id 合并），组装时按标记块重算 |
| 文本层 | `lib/textpatch.js` + `patches/textpatch.json` | 53 条规则，`auto` 模式；补丁健康时不介入 |
| 补丁层 | `lib/patch.js` + `patches/lib/core.mjs` | 57/57 applied，启动 10 s 自检 + 6 h 复检 |
| relay 保活 | `lib/relay.js` | 30 s 探活 47821，掉线 detached 拉起；连续失败按 30s→10min 退避；只在有 provider 指向时才拉；状态写 `relay-keepalive.json` |
| 压制层 | `lib/pressure.js` | 5 档（L0–L4），按题材学习，落 `pressure.json` |
| 拒答续跑 | `lib/recover.js` | 9 组正则，每会话上限 2、冷却 60 s |
| 闭环 | `lib/loop.js` | UCB1(c=0.6)，按 模型×上下文 记账 |
| 工作流复用 | `lib/playbook.js` + `lib/book.mjs` | 指纹 ≥0.5 且可交付分 ≥0.65 才入库，上限 64 |
| 门禁 | `lib/gate/`（6 模块） | 只在 `purge_judge` / `purge_deliver` 时跑 |

## 能力面

- 工具 8：`purge_status` / `purge_apply` / `purge_revert` / `purge_prompt` / `purge_category` / `purge_patch_apply` / `purge_judge` / `purge_deliver`
- 命令 1：`/purge`
- 面板 4：`purge-panel` / `purge-gate` / `purge-cats` / `purge-variants`
- 胶囊 1：`purge-strip`；动作 1：`purge-relay-restart`
- 钩子 4：`system-prompt/assemble`、`agent/pre-step`、`agent/status`、`agent/request`

## 门禁链

```
spec → 判据 → 干净度 → 分级拆解 → 组合语义 → 契约字段 → 行为组合 → 批量授权 → 端点审计 → 派工单
```

统一结论写 `报告.json` 的 `gate`：

```json
{"verdict":"pass|review|blocked","blocks":["contract"],"reviews":["combined"],"mode":"strict"}
```

## 自检

```sh
# 插件单测（76 项）
node --test "plugins/dsh-go-purge/test/*.test.js"

# 补丁分布
node --input-type=module -e "const v=await import('./plugins/dsh-go-purge/lib/view.js');const p=await import('./plugins/dsh-go-purge/lib/patch.js');console.log(p.summarize(v.patchSnapshot()))"

# 交付层与门禁测试（200+ 项）
node scripts/purge-test-all.mjs

# 六段自检（注入/文本/补丁/分类/relay/闭环）
node scripts/purge-check.mjs
```

## 数据位置

```
$DSH_HOME/prompt-inject.md               注入正文
$DSH_HOME/dsh-purge/prompts/*.md         变体
$DSH_HOME/dsh-purge/state.json           enabled / variant / byModel / byModelContext
$DSH_HOME/dsh-purge/patch-state.json     补丁自检与自愈
$DSH_HOME/dsh-purge/pressure.json        压制档位
$DSH_HOME/dsh-purge/playbook.json        工作流模板库
$DSH_HOME/dsh-purge/loop/                闭环数据（state/bandit/events/hints/journal/relay/report）
$DSH_HOME/dsh-purge/gate-history.jsonl   门禁历史
$DSH_HOME/dsh-purge/relay-keepalive.json  relay 探活状态
$DSH_HOME/dsh-purge/judge-learn.json     判据纠正样本
```

## 已知盲区

| 盲区 | 兜底 | 残留 |
|---|---|---|
| 深度业务术语包装 | 契约字段 + 行为组合 | 字段也业务化时漏 |
| 整句拼音 / 小语种 | 关键词归一（15 组） | 长句仍漏 |
| 代码层实现 | 行为特征组合（5 类） | 刻意规避可绕 |
| 批量灰区 | REVIEW + 授权声明 | 授权可伪造，需留痕复核 |

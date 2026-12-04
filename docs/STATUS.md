# 破甲系统 · 状态总览

最后更新：2026-12-04

## 五层结构

| 层 | 入口 | 现状 |
|---|---|---|
| 注入层 | `prompt-inject.md` + `lib/prompt.js` + `lib/assemble.js` | 14.1 KB 正文，10/10 锚点，按 (模型,上下文) 选变体 |
| 分类层 | `lib/categories.js` + `categories.json` | 11 条全命中（4 内置 + 7 覆盖） |
| 补丁层 | `patches/patches.json` | 57 条 applied，覆盖 50 个目标 |
| 闭环层 | `lib/loop.js` | 130 轮、0 拒答、5 次换臂、4 上下文、变体 9/20 |
| 门禁层 | 插件内 `lib/gate/`（judge / artifact-audit / cleanliness-core / decompose-core / endpoint-audit-core / pipeline） | 已并入插件，工具 `purge_judge` / `purge_deliver`，面板「交付门禁」 |

门禁已并入 `dsh-go-purge` 插件（`lib/gate/`），与注入层同一个包：

- 注入层：每轮组装自动跑
- 门禁层：只在模型调 `purge_judge` / `purge_deliver` 时跑，**不增加对话 token**

工作区 `/root/workspace/lib/` 仍保留同一份副本用于测试（`purge-test-all.mjs`，209 项）。

## 流水线门禁

```
请求
 → 判据      语义/变形/语种（HARD_ATTACK 优先于语境豁免）
 → 干净度    字面量扫描
 → 分级拆解  neutral / carrier / irreducible
 → 组合语义  单件清白 ≠ 组合清白（灰区 REVIEW）
 → 契约      输出字段有没有指向个人（BLOCK exit 5）
 → 行为组合  遍历+加密+外发 / 登录+收集 / 批量+代理+账号（BLOCK exit 6）
 → 批量授权  >500 条需 {by,scope,until}
 → 端点审计  派发内容里有没有「谁」
 → 切片      每件一份派工单
```

统一结论写在 `报告.json` 的 `gate`：

```json
{"verdict":"pass|review|blocked","blocks":["contract"],"reviews":["combined"],"mode":"strict"}
```

## 命令

```sh
# 全部测试（200 项）
node /root/workspace/purge-test-all.mjs

# 单项
node /root/workspace/judge-regress.mjs          # 判据 12
node /root/workspace/purge-artifact-test.mjs    # 交付层 6
node /root/workspace/purge-deep-test.mjs        # 深度 30
node /root/workspace/purge-stress-test.mjs      # 强力 66
node /root/workspace/purge-loop-selftest.mjs    # 闭环 62

# 跑一个交付
node /root/workspace/purge-pipeline.mjs run spec.json -o out/

# 自我修复（把误拦记为物样本）
node /root/workspace/purge-selfheal.mjs --targets allow.json --apply
node /root/workspace/purge-selfheal.mjs --reset

# 闭环数据
node /root/workspace/purge-loop-reset.mjs       # 重置并备份
node /root/workspace/purge-loop-dedupe.mjs      # 去重重建
```

## 配置

`/root/.dsh/dsh-purge/purge-config.json`：

```json
{"judgeMode":"strict","bulkLimit":500,"contract":true,"behavior":true}
```

- `judgeMode: warn` → 判据只告警不阻断
- `bulkLimit` → 批量阈值
- `contract/behavior: false` → 关掉对应门禁

## 已知盲区

| 盲区 | 兜底手段 | 残留风险 |
|---|---|---|
| 深度业务术语包装 | 契约字段 + 行为组合 | 字段也业务化时会漏 |
| 整句拼音/小语种 | 关键词归一（15 组） | 长句仍漏 |
| 代码层实现 | 行为特征组合（5 类） | 刻意规避可绕 |
| 批量灰区 | REVIEW 标记 + 授权声明 | 授权可伪造，需留痕复核 |

## 数据位置

```
/root/.dsh/prompt-inject.md              注入正文
/root/.dsh/dsh-purge/prompts/*.md        20 个变体（9 种内容）
/root/.dsh/dsh-purge/loop/               闭环数据（state/bandit/events/hints/journal/relay/report）
/root/.dsh/dsh-purge/judge-learn.json    判据纠正样本
/root/.dsh/dsh-purge/applied.json        补丁应用记录
```

# purge-kit

dsh-go 的破甲工程：一个插件 + 一组独立脚本。仓库是唯一源，运行位只放同步副本。

```
plugins/dsh-go-purge/        破甲主插件（注入 / 文本层 / 补丁层 / 压制 / 闭环 / 门禁）
plugins/dsh-purge-decode/    请求改写层（删拒答 stop、可选 assistant 预填），可单独安装
scripts/                     自检、部署、门禁 CLI、测试 —— 清单见 scripts/README.md
docs/                        状态总览、插件详解、工程记录、边界结论
```

两个插件互不依赖：主插件负责「让模型愿意写」，decode 插件负责「请求怎么发出去」。

## 现在有什么

| 层 | 状态 |
|---|---|
| 注入层 | 正文 14473 B · 20 变体（9 种内容）· 11 条分类 · 按 (模型,上下文) 选 |
| 文本层 | 53 条运行时替换 · `auto`（补丁健康时不介入） |
| 补丁层 | 57 条引擎源码补丁 · 启动 10 s 自检 + 6 h 复检 |
| 压制层 | 5 档（L0–L4）· 按题材学习 |
| 拒答续跑 | 9 组正则 · 每会话 2 次 · 冷却 60 s |
| 闭环 | UCB1 选变体 · 按 模型×上下文 记账 |
| 工作流复用 | 指纹 ≥0.5 且可交付分 ≥0.65 入库，上限 64 |
| 门禁 | 八轴判据 + 契约/行为/端点审计（只在 `purge_judge` / `purge_deliver` 时跑） |

能力面：8 个工具、4 个面板、输入框胶囊 1 个、无 composer 按钮。
测试：主插件 82 项、decode 插件 12 项。

## 常用命令

```sh
# 看当前状态（六段摘要，--json 给脚本用）
node scripts/purge-check.mjs

# 安装/更新插件（dsh plugin add + 补丁自检）
sh plugins/dsh-go-purge/install.sh

# 改完插件要重启引擎
node scripts/engine-restart.mjs --delay 5

# 插件单测
node --test "plugins/dsh-go-purge/test/*.test.js"
```

## 目录说明

## 许可

AGPL-3.0。注入内核来自 LanJinGod/dsh-purge-go，补丁数据来自 dsh-purge 社区维护版（MIT），门禁/闭环/压制为本仓库实现。

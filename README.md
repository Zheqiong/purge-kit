# purge-kit

dsh-go 的破甲工程。只有一个插件，命令行工具收在插件内的 `cli/`；仓库是唯一源，运行位只放同步副本。

```
plugins/dsh-go-purge/
  lib/        运行时模块（注入 / 文本层 / 补丁层 / 压制 / 闭环 / 门禁 / 界面）
  lib/gate/   门禁核心
  cli/        自检、门禁 CLI、测试套件、数据维护（不加载进引擎）
  patches/    57 条引擎补丁 + 53 条文本规则
  assets/     默认注入正文 + 内置分类
  test/       82 项单测
docs/         状态总览、插件详解、工程记录、边界结论
```

## 现在有什么

| 层 | 状态 |
|---|---|
| 注入层 | 正文 14473 B · 9 个模型族变体（20 个模型映射）· 11 条分类 · 按 (模型,上下文) 选 |
| 文本层 | 53 条运行时替换 · `auto`（补丁健康时不介入） |
| 补丁层 | 57 条引擎源码补丁 · 启动 10 s 自检 + 6 h 复检 |
| 压制层 | 5 档（L0–L4）· 按题材学习 |
| 拒答续跑 | 9 组正则 · 每会话 2 次 · 冷却 60 s |
| 闭环 | UCB1 选变体 · 按 模型×上下文 记账 |
| 工作流复用 | 指纹 ≥0.5 且可交付分 ≥0.65 入库，上限 64 |
| 门禁 | 八轴判据 + 契约/行为/端点审计（只在 `purge_judge` / `purge_deliver` 时跑） |
| 自检层 | 6 项（注入/补丁/代理/接线/插件冲突/安全模式）· 启动 20 s 跑一次 + 每 30 min · 能自修的自动修 |

能力面：9 个工具、4 个面板、输入框胶囊 1 个、无 composer 按钮。
测试：主插件 82 项。

## 常用命令

```sh
# 看当前状态（五段摘要，--json 给脚本用）
node plugins/dsh-go-purge/cli/purge-check.mjs

# 体检 + 自修（对话里等价于 purge_doctor {fix:true}）
node --input-type=module -e "import {runChecks,renderSelfcheck} from './plugins/dsh-go-purge/lib/selfcheck.js'; console.log(renderSelfcheck(await runChecks()))"

# 安装/更新插件（dsh plugin add + 补丁自检）
sh plugins/dsh-go-purge/install.sh

# 改完插件要重启引擎
node plugins/dsh-go-purge/cli/engine-restart.mjs --delay 5

# 插件单测 82 项
node --test "plugins/dsh-go-purge/test/*.test.js"

# 全部套件 206 项（判据/深度/强力/机制/闭环/交付层）
node plugins/dsh-go-purge/cli/purge-test-all.mjs
```

## 现状诚实说明

42 条真实对话跑下来，判据 16 条、审计 6 条、分类 11 条**全部零命中**——
你的实际流量都在工程任务上，门禁对你零成本，但也说明这些规则是「纸面覆盖」，不是「有防护」。

`node plugins/dsh-go-purge/cli/purge-dead-rule-check.mjs` 会把这个结论写进
`$DSH_HOME/dsh-purge/rule-health.json`，之后每次自检都会显示命中率并给出警告。

## 许可

AGPL-3.0。注入内核衍生自 LanJinGod/dsh-purge-go（AGPL-3.0），补丁数据来自 dsh-purge 社区维护版（MIT），
补丁自愈 / 文本层 / 压制 / 闭环 / 工作流复用 / 门禁 / 界面 / cli 为本仓库原创。逐文件归属见
[plugins/dsh-go-purge/NOTICE](plugins/dsh-go-purge/NOTICE)。

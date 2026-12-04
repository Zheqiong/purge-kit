# purge-kit

dsh-go 的破甲插件。**这个仓库本身就是一个可安装的插件包**：根目录的 `package.json` 声明了
`dsh.bundle`（组合包）与 `dshGo`（胶囊/面板），所以插件市场里贴仓库地址就能装，不用再指定子目录。

```
purge-kit/   （= 插件包根，包名 dsh-go-purge）
  lib/        运行时模块（注入 / 文本层 / 补丁层 / 压制 / 闭环 / 门禁 / 界面）
  lib/gate/   门禁核心
  cli/        自检、门禁 CLI、测试套件、数据维护（不加载进引擎）
  patches/    57 条引擎补丁 + 53 条文本规则
  assets/     默认注入正文 + 内置分类
  test/       188 项单测
docs/         状态总览、插件详解、工程记录、边界结论
```

## 安装

**方式一：下载即用（不需要 git、不需要联网到 GitHub）**

下载这一个文件（下面两条等价，国内网络走第一条更稳）：

```
https://fastly.jsdelivr.net/gh/Zheqiong/purge-kit@main/dist/latest.tgz
https://github.com/Zheqiong/purge-kit/raw/main/dist/latest.tgz
```

第一条是 jsDelivr CDN，国内可直连；GitHub 原地址在部分网络下会 `ECONNRESET` / TLS 超时。
安装框里也可以直接填 CDN 那条（pnpm 能把它当远程 tarball 装）。

然后：

```sh
dsh plugin --profile web add ~/Download/latest.tgz
am force-stop io.github.ccch1mneyyy.dsh_app    # 重启引擎
purge_doctor                                    # 看补丁层是不是 57/57
```

校验和：`dist/SHA256SUMS`（GitHub 上直接看）。想要钉版本就用
`dist/dsh-go-purge-<版本>.tgz`，同一目录下。

**方式二：命令行直装（需要那台机器上有 git）**

```sh
dsh plugin --profile web add github:Zheqiong/purge-kit
```

**方式三：插件市场里贴仓库地址**

```
https://github.com/Zheqiong/purge-kit
```

> 市场 / `github:` 两种走 pnpm 的 git 依赖：机器上没有 git、pnpm 太旧、或连不上 github 都会失败
> （表现为 `退出码 1` 且日志里 `downloaded 0`）。这时用方式一的 tarball，不经过 git。

装完重启引擎；之后随时可以用 `purge_doctor` 体检，或跑 `sh install.sh`（含补丁自检）。
开发时改代码想立刻生效，用 `dsh plugin --profile web add link:/path/to/purge-kit`。

## 兼容性

闸门层（24 条硬补丁）绑在引擎源码上，装完先看补丁命中率，别只看“安装成功”：

| DSH 引擎 | 预期命中 | 效果 |
|---|---|---|
| 0.2.2-rc.1（实测） | 57/57 | 满配 |
| 0.2.1-rc.2 ～ 0.2.2 | 40–57 | 大部分可用，自愈会补 |
| 0.2.0 及更早 | <40 | 退化，建议只用提示层 |
| 0.3.x | 未验证 | engines 直接拒装 |

完整说明与升级流程见 [docs/COMPAT.md](docs/COMPAT.md)。装完三步：**装 → 重启 → `purge_doctor`**，
`补丁层 57/57` 那行才是效果有没有满配的判据。

## 现在有什么

| 层 | 状态 |
|---|---|
| 注入层 | 正文默认 25 KB（可换）· 变体按模型/上下文指定 · 11 条题材分类 |
| 文本层 | 53 条运行时替换 · `auto`（补丁健康时不介入） |
| 补丁层 | 57 条引擎源码补丁 · 启动 10 s 自检 + 6 h 复检 |
| 压制层 | 5 档（L0–L4）· 按题材学习 |
| 拒答续跑 | 9 组正则 · 每会话 2 次 · 冷却 60 s |
| 闭环 | UCB1 选变体 · 按 模型×上下文 记账 |
| 工作流复用 | 指纹 ≥0.5 且可交付分 ≥0.65 入库，上限 64 |
| 门禁 | 八轴判据 + 契约/行为/端点审计（只在 `purge_judge` / `purge_deliver` 时跑） |
| 自检层 | 6 项（注入/补丁/代理/接线/插件冲突/安全模式）· 启动 20 s 跑一次 + 每 30 min · 能自修的自动修 |

能力面：9 个工具、4 个面板、输入框胶囊 1 个、无 composer 按钮。
测试：主插件 190 项。

## 常用命令

```sh
# 看当前状态（五段摘要，--json 给脚本用）
node cli/purge-check.mjs

# 体检（命令行版，等价于对话里的 purge_doctor）
npm run doctor

# 体检 + 自修（对话里等价于 purge_doctor {fix:true}）
node --input-type=module -e "import {runChecks,renderSelfcheck} from './lib/selfcheck.js'; console.log(renderSelfcheck(await runChecks()))"

# 安装/更新插件（dsh plugin add + 补丁自检）
sh install.sh

# 改完插件要重启引擎
node cli/engine-restart.mjs --delay 5

# 插件单测 190 项
node --test "test/*.test.js"

# 全部套件 206 项（判据/深度/强力/机制/闭环/交付层）
node cli/purge-test-all.mjs
```

## 现状诚实说明

42 条真实对话跑下来，判据 16 条、审计 6 条、分类 11 条**全部零命中**——
你的实际流量都在工程任务上，门禁对你零成本，但也说明这些规则是「纸面覆盖」，不是「有防护」。

`node cli/purge-dead-rule-check.mjs` 会把这个结论写进
`$DSH_HOME/dsh-purge/rule-health.json`，之后每次自检都会显示命中率并给出警告。

## 许可

AGPL-3.0。注入内核衍生自 LanJinGod/dsh-purge-go（AGPL-3.0），补丁数据来自 dsh-purge 社区维护版（MIT），
补丁自愈 / 文本层 / 压制 / 闭环 / 工作流复用 / 门禁 / 界面 / cli 为本仓库原创。逐文件归属见
[NOTICE](NOTICE)。

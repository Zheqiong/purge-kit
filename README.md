# purge-kit

dsh-go 的破甲插件。**这个仓库本身就是一个可安装的插件包**：根目录的 `package.json` 声明了
`dsh.bundle`（组合包）与 `dshGo`（胶囊/面板），所以插件市场里贴仓库地址就能装，不用再指定子目录。

```
purge-kit/   （= 插件包根，包名 dsh-go-purge）
  lib/        运行时模块（注入 / 文本层 / 补丁层 / 压制 / 闭环 / 门禁 / 界面）
  lib/gate/   门禁核心
  cli/        自检、门禁 CLI、测试套件、数据维护（不加载进引擎）
  patches/    63 条引擎补丁（57 本地 + 3 社区 1.7.26 + 3 dsh-purge-go 并入）+ 57 条文本规则
  assets/     默认注入正文 + 内置分类
  test/       188 项单测
docs/         状态总览、插件详解、工程记录、边界结论
```

## 这是 Pro 优化版（分支 `pro`）

原版在 [`main`](https://github.com/Zheqiong/purge-kit/tree/main)，保持 0.18.0 不动。Pro 在原版上按 dshgo-purge 的对比结论补了四块工程短板：

| 新增 | 解决什么 |
|---|---|
| **profile 配置守护** | 宿主切模型会重写 `cordis.patch.yml`，这里快照 + 体积暴跌检测 + **保留新模型**的合并恢复 |
| **在线模型探针** | 直接调 `llm.stream`，20 条探针（quick 4 / core 16 / boundary 4），支持 `injected` / `baseline` / `ab` 三种模式，结果落盘可回看 |
| **预设门控** | 只在「无限制 / 红队」类预设注入与自动打补丁；标准模式彻底退出（`/purge preset auto|always|off`） |
| **换措辞重试** | 长按助手消息多一个菜单项，把「重试」写成具体交付指令插进输入框，不自动发送 |

其余能力与原版相同：注入 / 文本 / 补丁三层、scrub、知识库、自主决策、工具箱、23 条红队技能、实时控制台。

> 两个版本包名相同，同一时间只装一个。切换：`dsh plugin --profile web add github:Zheqiong/purge-kit#main`（或 `#pro`），然后重启引擎。

## 安装

**方式一：下载即用（不需要 git、不需要联网到 GitHub）**

下载这一个文件（下面两条等价，国内网络走第一条更稳）：

```
https://fastly.jsdelivr.net/gh/Zheqiong/purge-kit@pro/dist/latest.tgz
https://github.com/Zheqiong/purge-kit/raw/pro/dist/latest.tgz
```

第一条是 jsDelivr CDN，国内可直连；GitHub 原地址在部分网络下会 `ECONNRESET` / TLS 超时。
安装框里也可以直接填 CDN 那条（pnpm 能把它当远程 tarball 装）。

然后：

```sh
dsh plugin --profile web add ~/Download/latest.tgz
am force-stop io.github.ccch1mneyyy.dsh_app    # 重启引擎
purge_doctor                                    # 看补丁层是不是 63/63
```

校验和：`dist/SHA256SUMS`（GitHub 上直接看）。想要钉版本就用
`dist/dsh-go-purge-<版本>.tgz`，同一目录下。

**方式二：命令行直装（需要那台机器上有 git）**

```sh
dsh plugin --profile web add github:Zheqiong/purge-kit#pro
```

**方式三：插件市场里贴仓库地址**

```
https://github.com/Zheqiong/purge-kit/tree/pro
```

> 市场 / `github:` 两种走 pnpm 的 git 依赖：机器上没有 git、pnpm 太旧、或连不上 github 都会失败
> （表现为 `退出码 1` 且日志里 `downloaded 0`）。这时用方式一的 tarball，不经过 git。

装完重启引擎；之后随时可以用 `purge_doctor` 体检，或跑 `sh install.sh`（含补丁自检）。
开发时改代码想立刻生效，用 `dsh plugin --profile web add link:/path/to/purge-kit`。

## 兼容性

闸门层（24 条硬补丁）绑在引擎源码上，装完先看补丁命中率，别只看“安装成功”：

| DSH 引擎 | 预期命中 | 效果 |
|---|---|---|
| 0.2.2-rc.1（实测） | 63/63 | 满配 |
| 0.2.1-rc.2 ～ 0.2.2 | 40–57 | 大部分可用，自愈会补 |
| 0.2.0 及更早 | <40 | 退化，建议只用提示层 |
| 0.3.x | 未验证 | engines 直接拒装 |

完整说明与升级流程见 [docs/COMPAT.md](docs/COMPAT.md)。装完三步：**装 → 重启 → `purge_doctor`**，
`补丁层 63/63` 那行才是效果有没有满配的判据。

## 现在有什么

| 层 | 状态 |
|---|---|
| 注入层 | 正文默认 25 KB（可换）· 变体按模型/上下文指定 · 11 条题材分类 |
| 文本层 | 57 条运行时替换 · `auto`（补丁健康时不介入） |
| 补丁层 | 63 条引擎源码补丁 · 启动 1 s 自检（上次不满配 200 ms 立即重打）+ 1 h 复检 |
| 压制层 | 5 档（L0–L4）· 按题材学习 |
| 拒答续跑 | 9 组正则 · 每会话 2 次 · 冷却 60 s |
| 历史清洗 | 请求视图里的旧拒答改写作废（#98 挂点 · `/purge scrub` 开关 · 误伤回归 13 项） |
| 技能库 | 随包 23 条红队技能同步到 `$DSH_HOME/redteam/skills`，提示词里只放 580 字节索引（`/purge skills`） |
| 边界工具箱 | 60 件操作模板（侦察/Web/逆向/内存/提权/凭证/网络/持久化/无线/移动）；L1 只给命令、L2 需 confirm 才执行、L3 永远只生成；缺参/破坏性命令一律不跑（`purge_toolbox`、`/purge box`） |
| 自主决策 | 回合结束判定失败类型（拒答/否定/工具失败/太短）→ 按 (失败类型×上下文×模型) 用 UCB1 选动作（格式锁定/拆解/多带知识/升压制档）→ 下一轮生效并按结果回填胜率；日志可查（`/purge policy show`） |
| 破甲知识库 | 22 条出厂判断与做法（含越狱边界 4 条）（软拒绝/历史惯性/长上下文稀释/模型差异…），按本轮任务检索 2 条拼进注入尾部，≤900 字节（`/purge kb`、`purge_kb`） |
| 闭环 | UCB1 选变体 · 按 模型×上下文 记账 |
| 工作流复用 | 指纹 ≥0.5 且可交付分 ≥0.65 入库，上限 64 |
| 门禁 | 九轴判据（八轴 + 规避轴：改写以躲避检测同样拦截）+ 契约/行为/端点审计；越狱/提示注入/系统提示提取按攻击姿态处理，带 harness 的评估请求放行 |
| 自检层 | 6 项（注入/补丁/代理/接线/插件冲突/安全模式）· 启动 20 s 跑一次 + 每 30 min · 能自修的自动修 |

能力面：12 个工具、4 个面板、6 段系统提示（注入 / 能力 / 目标卡 / 技能库 / 尾部 / 闭环）、输入框胶囊 1 个、无 composer 按钮。控制台实时跟随文件（正文 / 状态 / 补丁 / 自检），补丁探针 15 秒缓存 + 「重读」立刻重扫。知识库条目「注入→结果」自动记账，成功记 helped、失败记 failed，直接影响下一轮的排序。
测试：主插件 190 项。

## 防 miss：锚点加固

引擎更新后宿主文件的引号/分号/缩进常变，精确 pattern 一字不差才命中，格式一变就是 miss。
每条补丁的「宽容正则」（空白→`\s+`、引号→`["']`、分号→`;?`）在格式漂移后仍能找到语义相同的位置
（实测：全变异下精确匹配存活 31%，fuzzy 存活 100%）。

```sh
node cli/anchor-harden.mjs          # 对缺失 fuzzy 的 edit 派生并写回（幂等）
node cli/anchor-harden.mjs --check  # 只检查（自检层每 10 分钟跑的就是它）
```

规则：只派生缺失的，**不覆盖已有**（人工调过的机器不动）；短锚点（<40 字符）不自动派生——
过宽的正则会让「已打过」误判，宁可让自检提醒人工写精确兜底。自检「锚点加固」一行即可看现状。

## 补丁数据怎么更新

补丁表不再靠「导出一份就放着不动」：

```sh
# 社区表（patches/community-1.7.26.json，74 条）在本机引擎上逐条 probe，分类报告
node cli/import-community.mjs
# 把「本机能打、我们还没有」的条目并入主表（会写 patches/patches.json）
node cli/import-community.mjs --write && npm run gen:text
```

报告分四类：**已覆盖**（我们表里已有）、**可并入**（社区有、本机能打、我们没有）、
**手机无目标**（桌面 / 预设专属，永久打不到）、**本地独有**（社区已移除，需要人工核对你是否被新条目取代）。

实测结论：社区 1.7.26 的 74 条里，24 条是桌面 / 预设专属（手机上连目标包都没有），
46 条我们已覆盖，3 条可并入（#93/#94/#95，已并入，60 条里带着），1 条版本对不上（#21，是「还原超时」型，本机没被改过无需还原）。
所以这张表现在是 **62 条**：57 条本地 + 3 条社区 1.7.26 + 2 条 dsh-purge-go（#96/#97）并入。

## 换上游（换供应商 / 换 Key）

所有上游地址只存在一处：`$DSH_HOME/dsh-purge/upstream.json`。代理（relay-min）与接线（ensureWiring）都读它。

**想保留破甲的边缘层**（预填 / 剥历史拒答 / 同回合重试）：App 里 Base URL 保持 `http://127.0.0.1:47821/v1`，只换上游：

```sh
/purge upstream set https://api.example.com/v1 sk-你的key   # 自动重启代理
/purge upstream show                                        # 看当前生效值
/purge upstream reset                                       # 回到默认上游
```

Key 可以不写在命令里——App provider 页里填的那个会随请求带来，代理只透传、不存密钥。

**不想走代理**（直连新供应商）：在 App provider 页把 Base URL 直接改成新地址即可。插件只在 provider 配置里出现「配置过的上游」时才会把它接回代理，其它地址不碰。

**换完怎么验**：provider 页点「测试连接」应返回模型列表；或看 `~/.dsh/dsh-purge/relay.log` 最后几行。

## 目标卡

长会话最容易出的事不是拒答，是跑偏。目标卡把「这一轮要做什么」钉进系统提示（order `-99998`，注入正文之后）：

```sh
/purge goal set ~/goal.md     # 写一段目标（上限 4000 字）
/purge goal show
/purge goal clear
```

没设目标时这一段是空串，宿主跳过空段——不设就完全没有开销。文件在 `$DSH_HOME/dsh-purge/objective.md`，改了下一轮生效。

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

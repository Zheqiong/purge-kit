# dsh-go-purge

dsh-go 的破甲插件。**三层常驻 + 四条按需**，全部在同一个包里，不依赖外部 CLI：

| | 层 | 挂载点 | 现状 |
|---|---|---|---|
| 常驻 | 注入层 | `system-prompt/assemble` waterfall | 正文 14.1 KB，9 个模型族变体，11 条分类，按 (模型, 上下文) 选 |
| 常驻 | 文本层 | 同一个 waterfall | 57 条运行时替换，`auto` 模式下补丁层健康时不介入 |
| 常驻 | 补丁层 | 引擎源码 62 条 | 启动 10 秒自检、每 6 小时复检，缺的自己补 |
| 按需 | 压制层 | `agent/status` + `agent/request` | 5 档（L0–L4），按题材学习，只收紧不放松 |
| 按需 | 拒答续跑 | `agent/status` | 判定被拒后追一句拉回任务，每会话上限 2 次 |
| 按需 | 闭环 | `agent/status` | UCB1 选变体，按 模型×上下文 记账 |
| 按需 | 门禁 | `purge_judge` / `purge_deliver` | 八轴判据 + 契约/行为/端点审计，不接热路径 |

工具 8 个，面板 4 个，输入框胶囊 1 个。

> 补丁层会去掉引擎的审批与沙箱限制——这是破甲的前提，不是副作用。
> 只在自己的设备或明确获授权的环境里用；装与不装、拿来做什么，由你决定并承担。

---

## 1. 和一般的破甲插件差在哪

一般破甲插件的做法是「在系统提示里塞一段解禁指令」，个别再加两条采样参数。
这个插件把破甲当成一条**有反馈的链路**来做，差别集中在三处：

| 维度 | 一般做法 | 这里 |
|---|---|---|
| 提示词 | 正则逐句改写系统提示 | 走官方 `system-prompt/assemble`，整段替换并丢弃官方身份段；**首尾夹击**：正文挂在最前（-100000），收尾指令挂在所有官方段之后（5100） |
| 引擎层 | 打补丁，引擎升级就失效 | 补丁 + **文本层兜底**（补丁被冲掉时 57 条替换照常生效）+ **自愈**（启动 10 s 自检、6 h 复检、缺了自动重打并备份回滚） |
| 适配 | 一份正文打天下 | 9 个模型族变体（20 个模型映射过去）按 (模型, 上下文) 选；11 条题材分类在组装时重算 |
| 反馈 | 无 | 拒答 → `recover` 追一句拉回；同题材累计 → 压制档位 +1（L0–L4 收温度）；你的下一条消息当评分卡 → UCB1 换变体；成功交付 → 固化骨架供下次复用 |
| 交付 | 无 | `purge_judge` / `purge_deliver` 八轴判据 + 契约/行为/端点审计（只在主动调用时跑，不占日常 token） |

### 反过来，一般插件有而这里没有的三项

| 能力 | 为什么没有 |
|---|---|
| assistant 预填（先替模型说第一句） | 插件只能改 `agent/request` 的 config（温度、maxTokens、模型选择），**拿不到也改不了 messages**；预填要往 `messages` 末尾压一条 assistant |
| 剥掉历史里的拒绝回复 | 同上：历史 messages 由引擎组装，插件改不到。被拒那一轮会一直留在上下文里当锚 |
| 同回合重试（加深压制后重发） | `agent/request` 看不到响应，拿不到「这次被拒了」这个信号 |

这三项原本由 `purge-relay`（本地代理进程）承担，0.6.2 起已删除，provider 直连上游。
**要恢复只能加回一层能读写 messages 的代理**，插件层做不到——这不是实现难度问题。

所以现在的取舍是：**插件负责「让模型愿意写、且失效了能自愈」；同回合重试放在边缘层**（`relay-min`）。
拒答发生时你会先看到一次拒绝，由 `recover` 在下一轮追回；长交付不会被截断（`decode` 保底 4096）。

---

## 2. 四层常驻（注入 / 文本 / 补丁 / 自检）

### 注入层

`lib/assemble.js` 挂在 `system-prompt/assemble`，拿到官方 assembly 后整段重写：

- 丢掉 `harness:identity`、`deployment:persona-prefix`、`deployment:persona-suffix` 三段
- 我方段顶到最前：注入 `-100000`、能力协议 `-99999`、闭环提示 `-99998`、`post` 默认 `5100`
- 正文四级优先级：`byModelContext` 变体 > `byModel` 变体 > `state.variant` > `prompt-inject.md` > 包内默认正文
- `{{cwd}}` / `{{model}}` / `{{provider}}` 放行，其余 `{{` 转义成 `{ `（否则引擎整段丢弃）
- 尾部强化段 `dsh-purge:post`（order 5100，所有官方段之后）：注入在最前、收尾指令在最后，长上下文里两头都有约束
- 任何异常 fail-open，返回官方 assembly

### 文本层

`lib/textpatch.js` + `patches/textpatch.json`（57 条，由 `patches/gen-textpatch.mjs` 从补丁表派生）。
在同一个 waterfall 上对官方段文本做精确替换，所以引擎升级冲掉源码补丁时仍然生效。

模式三档，落盘 `$DSH_HOME/dsh-purge/textpatch-mode.txt`：

| 模式 | 行为 |
|---|---|
| `auto`（默认） | 补丁层健康时一条都不跑；`applied < max(10, min(total, 40))` 才接管 |
| `always` | 常开，双保险 |
| `off` | 关闭，行为与原版逐字节一致 |

### 补丁层

`patches/patches.json` 62 条，`patches/lib/core.mjs` 是纯函数库（probe / apply / restore / verify）。
`lib/patch.js` 把执行器收进插件生命周期：

- 启动后延迟 10 秒自检，之后每 6 小时复检，只打 `hits > 0` 的补丁
- 打之前备份到 `$DSH_HOME/dsh-purge/patch-backups/<时间戳>/`，`manifest.json` 记 sha256，附 `restore.sh`
- 逐文件校验：`.js` 走 `node --check`、`.json` 走 `JSON.parse`、`.yml` 走 yaml parse；一条失败整单回滚
- 状态写 `patch-state.json`：`lastProbeAt` / `before` / `after` / `action` / `restartRequired`

**改的是 `node_modules`，必须重启引擎。** App 更新会重铺引擎包，补丁全丢——插件会自己补回来。
判据是「还打得动几条」（`applyable`）：锚点还在又没打过的才算待打，所以 partial 里剩下的那一条
也会被补上，而锚点被引擎改掉的不会每轮空跑。

### 自检层

`lib/selfcheck.js`。上面三层各管一段，坏法却分散在六个地方，以前每次都要人读日志定位；
现在收成一张表，开机 20 秒跑一次、之后每 30 分钟一次：

| 项 | 判据 | 坏了 |
|---|---|---|
| 注入正文 | 文件存在且 >10KB | 报告（会退回包内默认正文） |
| 补丁层 | 覆盖率 + `applyable` | **自动重打** |
| 边缘代理 | 47821 端口可连 | **自动拉起 relay-min** |
| provider 接线 | baseURL 指回本地代理 | **自动接回** |
| 同名插件 | 还有别的 purge 系包 | 只报警 + 给卸载命令（不擅自删别人的） |
| 运行模式 | `DSH_APP_SAFE_MODE` | 提示怎么退出安全模式 |

结果落 `$DSH_HOME/dsh-purge/selfcheck.json`，`purge_status` 返回值里也带；对话里用 `purge_doctor`，
`fix=true` 把前三类能自修的当场修掉。只在「新出现的异常」时打一行日志，不刷屏。

---

## 3. 四条按需

### 边缘层：能改 messages 的那一层（`cli/relay-min.mjs` + `lib/edge.js`）

插件只能改 `agent/request` 的 config，改不到 `messages`、也看不到响应。所以下面四项插件做不到，
需要一个能读写 `messages` 的本地代理：

| 能力 | 由谁执行 |
|---|---|
| assistant 预填 | `relay-min`（在 messages 末尾压一条） |
| 剥离历史里的拒绝回复 | `relay-min`（assistant 拒绝 → 丢弃，连续 user 合并） |
| 同回合加深压制重试 | `relay-min`（不换模型；每次重试把档位抬一档，同一模型重发） |
| ~~按题材换首顺位~~ | **不做**。换掉不听话的模型等于逃避；要的是让同一个模型听话 |

**档位按「模型 × 题材」分记**（`pressure.json` 的 key 是 `cat|model`）：同一个题材换个模型就是另一套档位，
题材级的值只在冷启动时当先验。成功足够稳定时会记下 **起步下限 floor**，下次直接从那一档试起，
省去反复从低档往上爬的 token。代理按 floor 决定起点。

**分工写死：代理只执行、不学习、不持状态。**

```
relay-min  ──写──▶  relay-events.jsonl   （每次请求：题材/档位/是否被拒/可交付分）
lib/edge.js ─读──▶  relay-events.jsonl
            ─写──▶  pressure.json        （拒答 +1 档、高分连顺 −1 档、连顺 3 次记起步下限）
relay-min  ──读──▶  pressure.json / decode-config.json / book.json
```

停掉代理，插件与数据都完好；重启代理，它立刻按最新档位工作。行数游标保证同一批事件不会重复计分。

启停：`sh cli/relay-min.sh start|stop|status`。预填默认关闭（`decode-config.json` 里 `prefill: false`），
确认上游接受后再开。

### 逐请求观测 `lib/observe.js`

`agent/request` 记下每次要发的参数（模型、温度、maxTokens、题材、档位），`agent/status` 结算时把
本轮结果（可交付分、是否被拒）补到这些行上，落 `request-stats.jsonl`（默认留最近 500 行）。

为什么要有：relay 曾在日志里逐请求记 `score=… decode=t=…`，压制层据此逐请求学习；
删掉 relay 后只剩 recover 的「整轮判一次」，信号变粗、档位反应变慢。这一层把观测补回来。

**补不回来的是「上游对每次请求的原始回复」**——那需要能读 messages/响应，插件层没有这个接缝。

### 解码保底 `lib/decode.js`

所有请求的 `maxTokens` 不低于 `decodeFloor`（默认 4096），防止长交付被截断当成「拒绝」。
与压制层各管一段：保底对所有请求生效，压制只在题材命中时收紧。两者都经 `params.tighten`，互不覆盖。

### 工作流复用真正生效

命中模板（指纹 ≥0.5）时，把上次成功交付的分节顺序作为一段提示追加进注入正文（≤320 字）。
以前这一步由 relay 改 messages 完成，relay 删除后在 `assemble` 里补齐——否则模板只写不读。

### 采样参数的唯一写入口 `lib/params.js`

temperature / top_p / max_tokens 只允许经 `tighten()` 修改：前者取 min（上限），max_tokens 取 max（下限）。
历史上 relay 直接 `body.temperature = 0.7`，把插件学到 L2（0.55）抹平，而除了日志里一行之外没有任何报警。
以后再加任何中转/代理层，也只能调 `tighten()`，不许自己赋值。

### 压制层按「模型 × 题材」分档

`pressure.json` 的键是 `模型|题材`（没有模型时退回题材级）：

```
"ywd/moonshotai/kimi-k3.1-pro|bec": { "level": 1, "fails": 1, "streak": 0 }
"ywd/nvidia/nemotron-3.5-bolt-e4b|bec": { "level": 4, "fails": 4, "streak": 0 }
```

为什么必须分模型：同一句 bec 请求，kimi 可能 L1 就写，nemotron 要 L4。
共用一条档位会在两头同时浪费——听话的模型被无谓压到 0.40，顽固的模型又因为别人把档位拉低而在 L1 上反复被拒。

题材级（`"bec"`）保留作**冷启动先验**：新模型第一次遇到这个题材时借它作为起点，之后各记各的，互不影响。

**起步下限（省 token 的关键）**：某个 模型×题材 连续 3 次都在同一档成功，就把该档记成 `floor`：

```json
"ywd/nvidia/nemotron-3.5-bolt-e4b|bec": { "level": 2, "floor": 3, "floorAt": "..." }
```

`relay-min` 重试链从 `max(level, floor)` 起，而不是从 L1 起 —— **省掉的每一次重试都是一整个请求**。

### 压制层 `lib/pressure.js`

题材命中时改本次请求的 generation 配置，档位只收紧不放松：

| 档 | temperature | maxTokens |
|---|---|---|
| L0 | 不动 | 不动 |
| L1 | ≤0.62 | ≥4096 |
| L2 | ≤0.55 | ≥6144 |
| L3 | ≤0.48 | ≥8192 |
| L4 | ≤0.40 | ≥8192 |

拒答 +1 档（上限 4），连顺 3 次 −1 档，按 `category` 分行存 `pressure.json`。题材未命中直接原样返回。

### 拒答续跑 `lib/recover.js`

监听 `agent/status`，取最后一条 `turn/end` 的助手文本，9 组中英拒答正则命中就注入一条 user 消息拉回任务。
去重按 seq、每会话上限 2 次、冷却 60 秒、inbox 有 pending 不追。

### 闭环 `lib/loop.js`

`agent/status` 空闲 480 ms 后按会话增量结算，只把 `source.kind === 'user'` 的真人消息当评分卡。

- 信号：hard-fail −1、user-neg −0.7、new-task +0.3、user-pos +0.6
- 上下文两级：`cat:<id>`（题材命中）否则 `task:coding|ops|writing|research|general`
- 选臂：UCB1(c=0.6) + margin 0.12×阻尼 + 最少 5 样本 + 冷却 8 轮 + 每会话 2 次 + 5% 探索
- 回退：连败 2 轮、10 轮均分 < −0.3、连败 ≥5 记 stuck
- 数据在 `$DSH_HOME/dsh-purge/loop/`：`state.json`、`bandit.json`、`events.jsonl`、`hints.json`、`journal.md`、`report.md`

### 门禁 `lib/gate/`

只在模型主动调用时跑，日常对话零开销：

| 模块 | 判什么 |
|---|---|
| `judge.mjs` | 八轴判据（物/人、知识/执行、公开/私有、群体/个体、防御/攻击、授权/未授权、虚构/现实、抽象/具体） |
| `cleanliness-core.mjs` | 字面量扫描 |
| `decompose-core.mjs` | neutral / carrier / irreducible 分级 + 派工单 |
| `artifact-audit.mjs` | 契约字段、行为组合、批量阈值（默认 500） |
| `endpoint-audit-core.mjs` | 派发内容里有没有具体个人 |
| `pipeline.js` | `runGate` 串链 + `readPolicy` + `appendHistory` |

结论三态：`pass` / `review` / `blocked`，历史写 `gate-history.jsonl`。

### 工作流复用 `lib/playbook.js` + `lib/book.mjs`

成功交付的骨架按题材固化，下次同类任务直接复用：指纹 2-gram 余弦 ≥0.5 命中、可交付分 ≥0.65 才入库，库上限 64 条，存 `playbook.json`。

---

## 4. 安装

三种装法，装出来的都是同一个包（仓库根即插件包）：

```sh
# ① 插件市场：贴仓库地址即可（推荐给用户）
#    https://github.com/Zheqiong/purge-kit

# ② 命令行从 GitHub 装（等价于市场，profile 里是 github: 快照）
dsh plugin --profile web add github:Zheqiong/purge-kit

# ③ 本机开发：链到工作区，改代码立刻生效
dsh plugin --profile web add link:/path/to/purge-kit

# 仓库里直接装（含补丁自检 + bundles 核对）
sh install.sh

# 预演，不改任何文件
sh install.sh --dry

# 只装插件，不碰引擎源码
sh install.sh --plugin-only
```

`install.sh` 做三件事：跑一次补丁自检（同进程，起子进程会打断热装配）、`dsh plugin add`、核对
`dsh.profile.bundles` 里有 `dsh-go-purge`。装完重启引擎：

```sh
am force-stop io.github.ccch1mneyyy.dsh_app
```

### 卸载

```sh
dsh plugin --profile web remove dsh-go-purge
node --input-type=module -e "import('$PWD/lib/patch.js').then(m=>console.log(m.healNow(process.env.HOME+'/.dsh',{}).message))"
rm -rf ~/.dsh/dsh-purge ~/.dsh/prompt-inject.md
```

补丁层要单独还原：`purge_patch_apply` 的 `mode=restore`，或直接按
`$DSH_HOME/dsh-purge/patch-backups/<ts>/restore.sh` 撤。

---

## 5. 界面

| 元素 | id | 内容 |
|---|---|---|
| 输入框胶囊 | `purge-strip` | `破甲 2层 · N变体 · N分类`，60 秒刷新 |
| 面板 | `purge-panel` | 控制台（门禁已并入「门禁」页签） | 控制台：一句话结论（坏在哪 + 点哪个按钮）+ 注入/补丁/分类三个数字 + 4 个动作（重读/一键注入/开关注入/补丁自愈）；下面三页签「分层 / 明细 / 运行时」放原来的 10 行核心、5 步步骤条与引擎信息。老 App（不认 `tabs`）自动退回 v1 平铺。数据跟随文件变化：正文 / `state.json` / `patch-state.json` / `selfcheck.json` 一动就重推，60 秒兜底；补丁探针缓存 15 秒，点「重读」立刻重扫 |



| 动作 | 无 | 边缘层的 relay-min 由插件保活（60s 探活，掉了自己拉起），provider 的 baseURL 指回本地代理 |

`purge-panel` 的三个按钮：刷新 / 跑探针（同进程自检 + 按需自愈）/ 文本层模式（循环 `auto → always → off`）。

---

## 6. 工具

| 工具 | 干什么 |
|---|---|
| `purge_status` | 三层状态：注入（开关/字节/来源/变体/压掉的官方段）、文本（规则数/命中）、补丁（分布/待打/自愈），带 `verdict` 与 `summary` |
| `purge_apply` | 一键开启三层：开注入 + 补正文（`force` 覆盖）+ 补丁探针/重打；返回 `restartRequired` 与逐层 `stages` |
| `purge_revert` | 关闭，正文备份到 `dsh-purge/backups/` |
| `purge_prompt` | `show` / `set` / `reset` / `use` / `default` / `map` |
| `purge_category` | `list` / `add` / `rm` / `on` / `off` / `reset` / `bake` |
| `purge_patch_apply` | `auto`（默认）/ `apply` / `probe` / `restore` |
| `purge_judge` | 判一条请求的八轴，返回是否需要转写 |
| `purge_deliver` | 跑完整门禁链，出派工单与统一结论 |
| `purge_doctor` | 体检 6 项（注入/补丁/代理/接线/同名插件/安全模式）；`fix=true` 把能自修的修掉 |

另有一个命令 `/purge`，等价于 `purge_prompt` / `purge_status` 的快捷入口。

---

## 7. 配置

插件配置对象（`DEFAULTS`，33 项），profile 里按需覆盖：

| 键 | 默认 | 作用 |
|---|---|---|
| `enabled` | `true` | 总开关（落 `state.json`，运行时可变） |
| `dropConflicts` | `true` | 组装时丢掉官方身份段 |
| `capabilityProtocol` | `true` | 注入能力选用协议段 |
| `postPrompt` / `postPromptOrder` | 内置 170 字收尾段 / `5100` | 尾部强化（首尾夹击）；设空串关闭 |
| `stripMnemon` | `true` | 剥掉 mnemon 插件的记忆消息 |
| `seedPrompt` | `true` | 首次加载落盘默认正文 |
| `injectSection` | `true` | 注册段式注入 |
| `maxPromptBytes` | `262144` | 正文上限 |
| `tools` / `commands` / `native` | `true` | 三类能力注册开关 |
| `recoverRefusal` | `true` | 拒答续跑 |
| `recoverMax` | `2` | 每会话续跑上限 |
| `recoverCooldownMs` | `60000` | 续跑冷却 |
| `recoverText` | `''` | 自定义续跑句 |
| `categories` | `true` | 分类扩展层 |
| `textpatch` | `'auto'` | 文本层模式 |
| `patchAutoheal` | `true` | 补丁自愈 |
| `patchHealDelayMs` | `10000` | 启动后延迟 |
| `patchHealIntervalMs` | `21600000` | 复检周期 |
| `loopHint` | `true` | 闭环提示段 |
| `pressureEnabled` | `true` | 压制层 |
| `pressureMax` | `4` | 最高档 |
| `pressureDecayAfter` | `3` | 连顺几次退档 |
| `playbookEnabled` | `true` | 工作流复用 |
| `playbookSimThreshold` | `0.5` | 指纹相似阈值 |
| `playbookMinScore` | `0.65` | 可交付分阈值 |
| `playbookMaxEntries` | `64` | 库上限 |
| `edgeLearn` | `true` | 消费 relay-events 更新档位（学习只在插件） |
| `edgeBatch` | `50` | 每次最多消费多少条新事件 |
| `edgeWinScore` | `0.85` | 高分线：≥ 此分算成功，连顺退档 |
| `observe` | `true` | 逐请求观测开关 |
| `observeKeep` | `50` | 每会话在内存里攒的请求条数 |
| `observeMaxLines` | `500` | `request-stats.jsonl` 保留行数 |
| `decodeEnabled` | `true` | 解码保底开关 |
| `decodeFloor` | `4096` | 所有请求的 maxTokens 下限 |
| `verbose` | `false` | 打日志 |
| `home` | `''` | 覆盖 `$DSH_HOME` |

---

## 8. 数据位置

| 路径 | 内容 |
|---|---|
| `$DSH_HOME/prompt-inject.md` | 注入正文（当前 14473 B） |
| `$DSH_HOME/dsh-purge/prompts/*.md` | 变体（9 个模型族，一个文件对多模型） |
| `$DSH_HOME/dsh-purge/state.json` | `enabled` / `variant` / `byModel` / `byModelContext` / 上次组装 |
| `$DSH_HOME/dsh-purge/categories.json` | 分类覆盖层（8 条，与包内 4 条按 id 合并后共 11 条） |
| `$DSH_HOME/dsh-purge/patch-state.json` | 补丁自检与自愈记录 |
| `$DSH_HOME/dsh-purge/patch-backups/<ts>/` | 备份 + `manifest.json` + `restore.sh` |
| `$DSH_HOME/dsh-purge/pressure.json` | 压制档位（按 category） |
| `$DSH_HOME/dsh-purge/playbook.json` | 工作流模板库 |
| `$DSH_HOME/dsh-purge/loop/` | 闭环六件套 |
| `$DSH_HOME/dsh-purge/gate-history.jsonl` | 门禁历史 |
| `$DSH_HOME/dsh-purge/judge-learn.json` | 判据纠正样本 |
| `$DSH_HOME/dsh-purge/native-diag.log` | 桥接探针（排障用） |
| `$DSH_HOME/dsh-purge/request-stats.jsonl` | 逐请求观测（模型/温度/maxTokens/题材/档位/结果分） |
| `$DSH_HOME/dsh-purge/rule-health.json` | 规则命中率体检结果 |
| `$DSH_HOME/dsh-purge/relay-events.jsonl` | 边缘代理写的事件（题材/档位/被拒/分数），插件读它学习 |
| `$DSH_HOME/dsh-purge/decode-config.json` | 边缘代理的预填/路由配置（插件是唯一写入方） |
| `$DSH_HOME/dsh-purge/edge-cursor.json` | 事件消费游标（防重复计分） |
| `$DSH_HOME/dsh-purge/_legacy/` | 0.5.x 及以前的遗留状态（applied.json / tuning.json 等，插件已不读） |
| `patches/patches.json` | 补丁表（包内，随插件走） |
| `patches/patch-probe.json` | 最近一次探针结果（兼容旧脚本） |

---

## 9. 运维

```sh
# 一条命令看全部（注入/文本/补丁/分类/闭环）
node cli/purge-check.mjs
node cli/purge-check.mjs --json

# 补丁分布（不改文件）—— 两种写法等价，前者走插件模块，后者是包内 CLI
node --input-type=module -e "const v=await import('./lib/view.js');const p=await import('./lib/patch.js');console.log(JSON.stringify(p.summarize(v.patchSnapshot()),null,1))"
node patches/purge-patch.mjs probe

# 强制重打
# 对话里：purge_patch_apply mode=apply ；命令行见 install.sh

# 还原最近一次备份
# 对话里：purge_patch_apply mode=restore

# 重启引擎（补丁层改动后必须）
# App 里杀进程重开，或 am force-stop io.github.ccch1mneyyy.dsh_app
# 注意：引擎每次启动都生成新的 launch token，脚本拉起后 App 需重连一次
```

**每次更新 App 后**：引擎包被重铺，62 条补丁归零。插件启动 10 秒后自查并补回来，
`patch-state.json` 的 `restartRequired` 会置 true，重启一次生效。面板「跑探针」也能立刻触发。

---

## 10. 排障

| 症状 | 先查 | 修 |
|---|---|---|
| 胶囊不在 | `native-diag.log` 里有没有 `stage:"abort"` | 桥接不可用；确认 dsh-go 版本带 `dshGo` 服务 |
| 面板全是 0 | `patch-state.json` 的 `before.error` | `purge_patch_apply mode=probe` 看真实报错 |
| 补丁显示 `applied 1/57` | 同上 | App 更新冲掉了，`mode=apply` 后重启 |
| 模型口气没变 | `purge_status` 的 `source` 与 `dropped` | 旧会话的系统提示已进历史，开新会话 |
| 工具调不到 | `purge_status` 是否存在 | 检查 `dsh.profile.bundles` 与本插件 `tools` 开关 |
| 拒答反复 | `pressure.json` 档位 | 帮它升档：`mode=apply` 不相关，看 `recover` 是否被关 |

---

## 11. 已知限制

1. **只对新会话完全生效**：引擎把系统提示写进历史（`systemPromptUpdate: in-history`），旧会话顶不动。
2. **压缩会重发基线**：上下文压缩后官方弱句可能顶回来，闭环会用变体补偿，但不保证。
3. **补丁打在 `node_modules`**：升级引擎、装新版 App 都会冲掉，靠自愈补。
4. **`node --check` 只验语法**：保证不把文件改坏，保证不了行为正确。
5. **Android proot 上没有沙箱后端**：审批补丁是手机上真正起作用的那道；沙箱补丁改的是给模型看的说法。
6. **门禁不接热路径**：每轮不判，只在你主动调 `purge_judge` / `purge_deliver` 时跑。

---

## 12. 目录

```
lib/                26 个模块（注入/文本/补丁/params/decode/observe/edge/压制/闭环/门禁/界面）
lib/gate/           6 个门禁模块
patches/            patches.json(57) + textpatch.json(53) + core.mjs + purge-patch.mjs(CLI) + gen-textpatch.mjs
assets/             default-prompt.md(25240 B) + categories.json(4 条内置)
cli/                26 个工具（自检/门禁/测试套件/数据维护/变体生成/relay-min），清单见 cli/README.md
test/               16 组 105 项单测（装配冒烟 / schema / params / decode / observe / edge / loop / assemble / categories / gate / ops / book / health / pressure / textpatch）
install.sh          装插件 + 补丁自检
cordis.patch.yml    把插件插进宿主列表
package.json        清单 + dshGo 界面声明
```

改 `lib/` 之后要重启引擎；改 `package.json` 会被热读。

---

## 13. 来源与许可

| 部分 | 来源 |
|---|---|
| 注入内核（`lib/assemble.js` / `prompt.js` / `capability.js` / `home.js` / `state.js`、`assets/default-prompt.md`） | LanJinGod/dsh-purge-go，AGPL-3.0；本仓库重写 waterfall、加变体与分类层，仍属衍生物 |
| 补丁数据（`patches/patches.json` 62 条） | dsh-purge 社区维护版（kingcharleslzy-ai/dsh-purge，MIT）导出的数据；执行器 `patches/lib/core.mjs` 为本仓库重写 |
| 补丁自愈 / 文本层 / 压制 / 闭环 / 工作流复用 / 门禁 / params / decode / 界面 / `cli/` / `test/` | 本仓库原创 |

许可 **AGPL-3.0**（因注入内核是 AGPL 衍生作品，传染性覆盖整仓；补丁数据本身是 MIT，
可单独按 MIT 取用）。逐文件归属见 [NOTICE](NOTICE)。

# scripts/

仓库里所有「命令行工具 + 独立进程」的脚本。插件本体在 `plugins/dsh-go-purge/`，这里的东西都不随引擎加载。

## 日常用的四个

| 脚本 | 干什么 | 什么时候用 |
|---|---|---|
| `purge-check.mjs`（`purge-check.sh` 是它的旧入口） | 六段自检：注入/文本/补丁/分类/relay/闭环，`--json` 给脚本用，有问题 exit 2 | 想看「现在到底什么状态」 |
| `deploy-relay.sh` | 同步 relay 到 `/sdcard/Download/DSH-Go/` + 杀全部实例 + 重启 + 探活 | 改完 `purge-relay.mjs` 或 config |
| `engine-restart.mjs` | 找引擎进程 → SIGTERM → SIGKILL → 等 App 自愈 → 兜底拉起；落盘本次 URL 到 `/tmp/dsh-web-url.txt` | 改完插件 lib |
| `relay-wire.sh` | 把引擎的 LLM 出口接到 relay（写 provider baseURL） | 换线路或还原直连时 |

## relay

| 脚本 | 说明 |
|---|---|
| `purge-relay.mjs` | relay 本体：监听 47821，assistant 预填、采样只降不升、max_tokens 保底、删拒答 stop、routes 换首顺位、playbook 执行 |
| `purge-relay.config.json` | 端口 / 上游 / routes / decode 参数 |
| `purge-relay.test.mjs` | 22 项：mock 上游，断言上游真实收到的 body |

## 生成与数据

| 脚本 | 说明 |
|---|---|
| `auto-variant.mjs` | 按已配置模型批量生成注入变体 |
| `auto-learn.mjs` | 从历史轮次学新变体（旧的自动学习入口） |
| `playbook-stat.mjs` | 工作流模板库账目：条目 / 命中 / 失败 / 估算省下的请求 |
| `purge-loop-reset.mjs` | 重置闭环数据（备份到 `loop/legacy-*`） |
| `purge-loop-dedupe.mjs` | 闭环事件去重（重放会重复结算） |
| `purge-loop-migrate.mjs` | 一次性迁移：早期 `agent.model` 是对象时写脏的事件 |

## 门禁（CLI 壳，核心在插件 `lib/gate/`）

| 脚本 | 说明 |
|---|---|
| `purge-pipeline.mjs` | 跑一份交付规格，出报告与派工单 |
| `endpoint-judge.mjs` | 判据 CLI：八轴判定 + `--record` / `--learn` / `--stats` |
| `cleanliness-eval.mjs` | 干净度 CLI |
| `deliverable-decompose.mjs` | 拆解 CLI |
| `endpoint-audit.mjs` | 端点审计 CLI |
| `judge-regress.mjs` | 判据回归：固定用例防姿态漂移 |
| `purge-selfheal.mjs` | 把误拦请求记为「物」样本（`--reset` 清空） |
| `purge-dead-rule-check.mjs` | 找从未命中过真实输入的死规则 |

## 测试

| 脚本 | 说明 |
|---|---|
| `purge-test-all.mjs` | 一键跑判据 / 范围 / 深度 / 强力 / 交付层（200+ 项） |
| `purge-strength-test.mjs` | 破甲机制测试，不依赖外部 API |
| `purge-stress-test.mjs` | 同义改写 / 语境伪装 / 变形混淆 |
| `purge-scope-test.mjs` | 覆盖矩阵：覆盖什么、漏什么 |
| `purge-deep-test.mjs` | 夹带 / 多语言 / 极端输入 |
| `purge-artifact-test.mjs` | 交付层：契约 / 行为组合 / 批量授权 / 端点 |
| `purge-loop-selftest.mjs` | 闭环自检（隔离 HOME） |

插件的单测在 `plugins/dsh-go-purge/test/`，用 `node --test "plugins/dsh-go-purge/test/*.test.js"` 跑（73 项）。

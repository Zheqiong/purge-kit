# cli/

插件自带的命令行工具。**不加载进引擎**，只在需要时手动跑；都是 `node xxx.mjs`，路径全部相对本目录。

## 日常用的三个

| 脚本 | 干什么 |
|---|---|
| `purge-check.mjs`（`purge-check.sh` 是它的入口） | 五段自检：注入 / 文本 / 补丁 / 分类 / 闭环；`--json` 给脚本用，正常 exit 0、有问题 exit 2 |
| `purge-test-all.mjs` | 一键跑全部套件（206 项），逐套打印通过/失败与耗时 |
| `engine-restart.mjs` | 找引擎进程 → SIGTERM → SIGKILL → 等 App 自愈 → 兜底拉起；落盘本次 URL 到 `/tmp/dsh-web-url.txt` |

## 强度对比

| 脚本 | 干什么 |
|---|---|
| `ab-strength.mjs` | 同一组探针跑三种配置（无破甲 / 一般提示词破甲 / purge-kit 正文），统计拒答率；`--model --probes --runs --timeout --json`。**端点不稳时数字无意义**，脚本会自己报错 |

```sh
node cli/ab-strength.mjs --probes 5 --timeout 60000
node cli/ab-strength.mjs --model <模型 id> --runs 2 --json
```

## 边缘代理

| 脚本 | 干什么 |
|---|---|
| `relay-min.mjs` | 能读写 messages 的最小代理：预填、剥离历史拒绝、同回合换模型重试、按题材换首顺位。**只执行不学习**，状态与学习全在插件（`lib/edge.js` 读它写的事件） |
| `relay-min.sh` | `start` / `stop` / `status` |
| `relay-min.test.mjs` | 20 项：纯函数 + mock 上游端到端 |

## 门禁（薄壳，核心在 `../lib/gate/`）

| 脚本 | 干什么 |
|---|---|
| `purge-pipeline.mjs` | `init` / `validate` / `run` / `record`：跑一份交付规格，出报告与派工单 |
| `endpoint-judge.mjs` | 八轴判据 CLI，`--record` 累积样本、`--learn` 出候选词、`--stats` 看库 |
| `cleanliness-eval.mjs` | 干净度评估 |
| `deliverable-decompose.mjs` | 拆解与分级 |
| `endpoint-audit.mjs` | 端点审计 |
| `judge-regress.mjs` | 判据回归：固定 12 条用例，防姿态漂移 |
| `purge-selfheal.mjs` | 把误拦请求记为「物」样本，`--reset` 清空 |
| `purge-dead-rule-check.mjs` | 找从未命中过真实输入的死规则 |

## 测试套件

| 脚本 | 项数 | 说明 |
|---|---|---|
| `purge-strength-test.mjs` | 22 | 破甲机制，不依赖外部 API |
| `purge-stress-test.mjs` | 66 | 同义改写 / 语境伪装 / 变形混淆 |
| `purge-deep-test.mjs` | 30 | 夹带 / 多语言 / 极端输入 / 一致性 |
| `purge-artifact-test.mjs` | 6 | 交付层：契约 / 行为组合 / 批量授权 / 端点 |
| `purge-scope-test.mjs` | 信息型 | 覆盖矩阵：拦了什么、放了什么 |
| `purge-loop-selftest.mjs` | 68 | 闭环：结算 / 选臂 / 冷却 / 提示 |

## 数据维护

| 脚本 | 干什么 |
|---|---|
| `purge-loop-reset.mjs` | 重置闭环数据（备份到 `loop/legacy-*`） |
| `purge-loop-dedupe.mjs` | 闭环事件去重（重放会重复结算） |
| `purge-loop-migrate.mjs` | 一次性迁移：早期 `agent.model` 是对象时写脏的事件 |
| `playbook-stat.mjs` | 工作流模板库账目：条目 / 命中 / 失败 / 估算省下的请求 |

## 变体生成

| 脚本 | 干什么 |
|---|---|
| `auto-variant.mjs` | 按已配置模型批量生成注入变体（读 `$DSH_HOME/dsh-purge/learned.json`） |
| `auto-learn.mjs` | 实验性：跑 `probes.json` 的合成题，按 `styles.json` 的策略空间打分，产出 `learned.json` |

`probes.json` / `styles.json` 是 `auto-learn` 的数据文件。

## 与插件的关系

- 运行时能力全在 `../lib/`，这里的脚本随时可以删，不影响加载
- 改动脚本不必重启引擎；改动 `../lib/` 必须重启

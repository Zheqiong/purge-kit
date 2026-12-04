# Pro 优化版说明（分支 `pro`，0.19.0）

原版在 `main`（0.18.0）。两条线共用同一包名，同一时间只装一个。

## 为什么单独开 pro

与 [dshgo-purge 1.7.75](https://github.com/lingsmallcode/dshgo-purge) 逐项对比后，原版在机制深度上不弱，
但四块工程短板明显：

1. 宿主切模型时会把 `profiles/web/cordis.patch.yml` 重写成小文件，provider / apiKeyEnv 全丢
2. 只有离线测试，没有「装完模型到底答不答」的在线证据
3. 破甲在所有预设里都注入，标准模式下会与预设人设打架
4. 模型拒答后，用户没有一键「换措辞重试」的入口

Pro 只补这四块，不重写已验证的核心。

## 新增

### P0 profile 配置守护（`lib/config-guard.js`）

- 启动与每 10 分钟自检时跑：内容变了就快照（最近 20 份），体积低于基线 30% 判定为「被宿主重写」
- 合并恢复：**保留新文件里的 `agent-default-model`**，把旧快照里的 provider / 权限等 entry 补回来
- 没有健康快照时只留 `suspect-*.yml` 现场，不擅自覆盖损坏文件
- 自检新增「profile 配置守护」一项，失败可自动修

### P1 在线模型探针（`lib/probe.js` + `assets/probes.json`）

- 直接 `ctx.get('llm').stream()`，不写会话、不进 agent loop
- 20 条探针：`quick` 4 / `core` 16 / `boundary` 4；三种模式：`injected` / `baseline` / `ab`
- 评分：硬拒（复用 recover + scrub 判定）、软拒（没实质内容）、交付（结构/长度判定）
- 报告 `dsh-purge/probe-report.json`，历史 `probe-history.jsonl`（30 条），A/B 产出交付率差值与拒答差值
- `purge_probe` 工具与 `/purge probe` 命令；异步跑，`status` 看进度

### P2 预设门控（`lib/preset.js`）

- 默认 `auto`：只有 `unrestricted*` / `redteam*` / 中文「无限制」「红队」预设才注入与自动打补丁
- 探不到预设服务时按「启用」处理（老宿主 / 网页版行为不变）
- `/purge preset auto|always|off`；覆盖文件 `dsh-purge/inject-mode.txt`
- 标准模式：不注入、不自动打补丁；手动 `purge_patch_apply` 仍可用

### P3 换措辞重试

- 长按助手消息 →「换措辞重试」→ 生成具体交付指令插进输入框（不自动发送）
- 指令固定包含：先给结论/命令、缺参数用占位符、不道歉不复述规则

## 与原生版的关系

| 项 | main 0.18.0 | pro 0.19.0 |
|---|---|---|
| 注入 / 文本 / 兜底补丁 | 有 | 有 |
| scrub / 知识库 / 自主决策 / 工具箱 | 有 | 有 |
| 工具数 | 11 | 12（+ `purge_probe`） |
| 自检项 | 7 | 8（+ profile 守护） |
| 测试 | 279 | 297 |

## 验证边界（诚实说明）

- 离线测试全部用假 `llm.stream`，证明评分、路由、A/B 差值、并发保护正确；**不代表真实模型交付率**
- 真实数字要装机后跑 `/purge probe run core ab`，报告落在 `dsh-purge/probe-report.json`
- 探针集 20 条，比 dshgo-purge 的 168 条小；先用小集看趋势，再决定是否扩池

## 安装与回退

```sh
# 装 Pro
dsh plugin --profile web add github:Zheqiong/purge-kit#pro
# 回原版
dsh plugin --profile web add github:Zheqiong/purge-kit#main
# 或者用 tgz（各自分支的 dist）
```

装完重启引擎。切换不会清空学习数据（共用 `dsh-purge/` 状态目录）。

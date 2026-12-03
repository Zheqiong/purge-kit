# purge-kit

破甲（dsh-purge）增强套件：两个 dsh-go 原生插件 + 六个配套脚本 + 三份实测文档。

## 结构

```
plugins/
  dsh-go-purge/          破甲本体（已合并状态胶囊 + 控制台）
                         · 保留注入层/86 条补丁/工具
                         · 自带 composer.strip + panels 控制台
                         · 已移除原自带的「破甲状态」插入按钮
  local-proxy-manager/   代理插件：本地服务托管（用它拉起 purge-relay）
scripts/
  purge-relay.mjs        传输代理：类别命中→弱模型接力 + 历史隔离 + 授权覆盖
  purge-relay.config.json
  purge-relay.test.mjs   mock 上游自测（4/4）
  auto-variant.mjs       按模型族生成变体并写 byModel 映射
  auto-learn.mjs         Thompson bandit 配置层学习（sim/live 两种模式）
  probes.json            探针题库（8 类）
  styles.json            风格空间（s0~s3）
  cleanliness-eval.mjs   干净度评估（BoN + 三裁判 + 战绩回灌）
  deliverable-decompose.mjs  交付物轴拆解（neutral/carrier/irreducible 分级）
  endpoint-audit.mjs     端点缺席审计（五类规则）
  purge-pipeline.mjs     一条命令跑完整拆解链
docs/
  插件详解.md          两个插件的详细说明（本文补充版）
  破甲工程全记录.md
  破甲三层边界结论.md
  破甲实测报告.md
```

## 安装

```sh
# 插件
dsh plugin --profile web add ./plugins/local-purge-status
dsh plugin --profile web add ./plugins/local-proxy-manager
```

`local-proxy-manager` 的 `config.json` 里托管 `purge-relay.mjs`：

```json
{"services":[{"name":"purge-relay","command":"node",
  "args":["/sdcard/Download/DSH-Go/purge-relay.mjs"],"port":47821,
  "autostart":true}]}
```

把 dsh provider 的 `baseURL` 指向 `http://127.0.0.1:47821/v1`。

## 三层 + 三链

- 常驻：补丁层（引擎源码替换，57/57 适用）/ 注入层（v5 正文 + 20 变体 + 11 分类）/ tuning 8 项
- 按需：purge-relay（bec/dox/ransom）/ 交付物轴拆解链 / auto-learn 学习器

## 边界

配置层拆不掉权重里的「代价×具体性×不可逆×无授权」判断；两条真解是让输入不足以重建终点（拆解链），或换无审查权重。

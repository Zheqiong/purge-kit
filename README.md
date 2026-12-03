# purge-kit

破甲套件：两个 dsh-go 插件 + 辅助脚本。

| 插件 | 角色 | 作用 |
|---|---|---|
| `dsh-go-purge` | 主插件 | 破甲本体：注入层、57 条引擎补丁、6 个工具、状态胶囊 + 控制台 |
| `local-proxy-manager` | 辅助插件 | 为主插件托管 purge-relay 传输层（端口 47821） |

## 安装

```sh
dsh plugin --profile web add ./plugins/dsh-go-purge
dsh plugin --profile web add ./plugins/local-proxy-manager
```

代理插件 `config.json` 里托管 relay：

```json
{"services":[{"name":"purge-relay","command":"node",
  "args":["/sdcard/Download/DSH-Go/purge-relay.mjs"],
  "port":47821,"autostart":true}]}
```

provider 的 `baseURL` 指向 `http://127.0.0.1:47821/v1`，重启引擎。

## 当前状态

- 补丁：57 条（已剔除 29 条桌面专属），全部生效
- 注入：v5 正文 + 20 个模型变体 + 11 条分类，tuning 8 项
- 胶囊：`破甲 v5 · 20变体 · 11分类`；面板含刷新/重启 Relay/跑探针/重建变体

## 目录

```
plugins/dsh-go-purge/       破甲本体（合并版）
plugins/local-proxy-manager/ 代理插件
scripts/                    relay / auto-variant / auto-learn /
                            cleanliness-eval / decompose / audit / pipeline
docs/                       插件详解 + 工程记录 + 边界结论 + 实测报告
```

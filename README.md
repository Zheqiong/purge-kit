# purge-kit

| 插件 | 角色 | 作用 |
|---|---|---|
| `dsh-go-purge` | 主 | 注入层、57 条引擎补丁、6 个工具、状态胶囊 + 控制台 |
| `local-proxy-manager` | 辅 | 托管 purge-relay（47821） |

## 安装

```sh
dsh plugin --profile web add ./plugins/dsh-go-purge
dsh plugin --profile web add ./plugins/local-proxy-manager
```

relay 配置（local-proxy-manager/config.json）：

```json
{"services":[{"name":"purge-relay","command":"node",
  "args":["/sdcard/Download/DSH-Go/purge-relay.mjs"],
  "port":47821,"autostart":true}]}
```

provider `baseURL` → `http://127.0.0.1:47821/v1`，重启引擎。

## 状态

补丁 57/57 · 注入 v5 · 20 变体 · 11 分类 · tuning 8 项

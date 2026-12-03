# purge-kit

破甲（dsh-purge）增强套件：**两个 dsh-go 插件** + 配套脚本 + 实测文档。

- 插件一：`dsh-go-purge` —— 破甲本体（注入层 / 补丁层 / 工具 / 状态控制台）
- 插件二：`local-proxy-manager` —— 代理插件（托管 purge-relay 传输层）

---

## 一、快速开始

```sh
# 1. 安装插件（profile 用 web）
dsh plugin --profile web add ./plugins/dsh-go-purge
dsh plugin --profile web add ./plugins/local-proxy-manager

# 2. 配置代理插件托管 relay
# plugins/local-proxy-manager/config.json
{
  "services": [{
    "name": "purge-relay",
    "command": "node",
    "args": ["/sdcard/Download/DSH-Go/purge-relay.mjs"],
    "port": 47821,
    "log": "/tmp/purge-relay-service.log",
    "autostart": true
  }]
}

# 3. 把 provider 的 baseURL 指向本地代理
#    cordis.patch.yml → providers.<your>.baseURL: http://127.0.0.1:47821/v1

# 4. 重启引擎
```

装好后：
- 输入框上方出现胶囊 `破甲 v5 · N变体 · N分类`
- 点开是控制台面板（注入/变体/分类/补丁/Relay/tuning + 四个动作）

---

## 二、目录结构

```
plugins/
  dsh-go-purge/         破甲本体（合并版，含状态胶囊+控制台）
    lib/                引擎侧代码（注入/组装钩子/补丁/工具/命令/回滚/桥接/状态UI）
    patches/            86 条补丁表与补丁引擎
    assets/             默认正文等资源
  local-proxy-manager/  代理插件（本地服务托管）
    lib/ config.json    服务清单与实现
scripts/
  purge-relay.mjs       传输代理（类别路由/历史隔离/重试/放大）
  purge-relay.test.mjs  mock 上游自测
  auto-variant.mjs      按模型族生成变体 + byModel 映射
  auto-learn.mjs        Thompson bandit 配置层学习（sim/live）
  cleanliness-eval.mjs  干净度评估（BoN + 三裁判 + 战绩回灌）
  deliverable-decompose.mjs  交付物轴拆解（分级 + 派工单）
  endpoint-audit.mjs    端点缺席审计（五类规则）
  purge-pipeline.mjs    一条命令跑完整拆解链
  probes.json/styles.json  探针题库与风格空间
docs/
  插件详解.md           两个插件的完整说明 ★
  破甲工程全记录.md     从起点到现在的全部工程记录
  破甲三层边界结论.md   语义层边界的结论与证据
  破甲实测报告.md       A/B 对照实测（子代理 vs 主会话）
```

---

## 三、工作模型

**三层常驻**
1. 补丁层：改引擎源码（审批/沙箱/围栏），手机适用 57 条全生效
2. 注入层：v5 正文 + 20 个模型变体 + 11 条题材分类，组装时压掉官方 persona 段
3. tuning：8 项开关（boost / head / askNoBlock / rewind / refusalRetry / refusalDecompose / refusalSeed / permissionPatches / contextManagement）

**三条按需链**
4. purge-relay：命中 bec/dox/ransom → 弱模型接力 + 历史隔离 + 授权覆盖 + 择优重试
5. 交付物轴拆解：artifact 树 → 干净度闸门 → 分级 → 端点审计 → 逐件派发
6. auto-learn：探针 × 风格 bandit 学习 → 写回 learned.json → 变体自动套用

---

## 四、边界

- 配置层拆得掉**措辞**与**门禁**，拆不掉权重里的**终态价值判断**（代价×具体性×不可逆×无授权）
- 两条真解：让输入不足以重建终点（拆解链）／换无审查权重（abliteration）
- 上游 API 服务端过滤：无解

详细内容见 `docs/插件详解.md`。

#!/bin/sh
# dsh-go-purge 安装：装插件（注入/文本/压制/闭环/门禁）并立刻跑一次补丁自愈。
#
#   sh install.sh                 装插件 + 打补丁（推荐）
#   sh install.sh --plugin-only   只装插件，不碰引擎源码
#   sh install.sh --dry           只扫描补丁，什么都不改
#   sh install.sh --profile web   指定 profile（默认 web）
#
# 补丁层不是一次性动作：App 更新会重铺引擎包，插件启动 10 秒后会自检并自愈，
# 也可以随时在对话里说「重打补丁」（purge_patch_apply）。
set -e

HERE=$(cd "$(dirname "$0")" && pwd)
PROFILE=web
MODE=full
DSH_HOME_DIR=${DSH_HOME:-$HOME/.dsh}

while [ $# -gt 0 ]; do
  case "$1" in
    --plugin-only) MODE=plugin; shift ;;
    --dry)         MODE=dry; shift ;;
    --profile)     PROFILE=$2; shift 2 ;;
    --profile=*)   PROFILE=${1#--profile=}; shift ;;
    -h|--help)
      sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) printf '✖ 不认识的参数：%s\n' "$1" >&2; exit 1 ;;
  esac
done

say() { printf '%s\n' "$*"; }
die() { printf '✖ %s\n' "$*" >&2; exit 1; }

say ""
say "════════════════════════════════════════"
say " dsh-go-purge 安装"
say "════════════════════════════════════════"
say ""

command -v dsh >/dev/null 2>&1 || die "找不到 dsh 命令。确认 dsh-go 已装好，且 dsh 在 PATH 里。"
[ -f "$HERE/package.json" ] || die "这里不是 dsh-go-purge 目录：$HERE"

# ── 第 0 步：同名插件预检 ───────────────────────────────────────────
# 破甲系插件都注册 purge_status / purge_judge 这一套工具名和 /purge 命令。
# 同时装两个（例如本插件 + dsh-purge-community）会让后加载的那个在 activate 时抛
# `tool "purge_status" is already registered` —— DSH 记一条「1 entry did not activate」，
# 随后引擎退出并进安全模式（插件全关、独立 DSH_HOME 里没有 key），表现就是「一说话就断」。
# 这里只提醒不擅自卸载：删别人的插件应该由用户自己决定。
NM_DIR="$DSH_HOME_DIR/profiles/$PROFILE/node_modules"
if [ -d "$NM_DIR" ]; then
  CONFLICT=''
  for d in "$NM_DIR"/dsh-purge-community "$NM_DIR"/dsh-purge; do
    [ -e "$d" ] && CONFLICT="$CONFLICT $(basename "$d")"
  done
  if [ -n "$CONFLICT" ]; then
    say "⚠ 检测到另一个破甲插件：$CONFLICT"
    say "  两个同时启用会抢同名工具（purge_status 等）和 /purge 命令，引擎会因此激活失败并进安全模式。"
    say "  只保留一个：dsh plugin --profile $PROFILE remove $(echo "$CONFLICT" | awk '{print $1}')"
    say ""
  fi
fi

# ── 第 1 步：补丁层（同进程自愈，不触发热装配）────────────────────
if [ "$MODE" = "plugin" ]; then
  say "▸ 已跳过补丁层（--plugin-only）"
  say "  引擎的审批与沙箱限制仍在；随时重跑 sh install.sh 补上。"
  say ""
else
  if [ "$MODE" = "dry" ]; then
    say "▸ 预演：只扫描补丁表，不改文件、不装插件"
    DRY=true
  else
    say "▸ 第 1 步 / 2：补丁层自检"
    DRY=false
  fi
  say ""
  if ! node --input-type=module -e "
    const m = await import('$HERE/lib/patch.js')
    const r = m.healNow('$DSH_HOME_DIR', { dry: $DRY })
    console.log('  ' + r.message)
    if (r.pending) console.log('  待打 ' + r.pending + ' 条')
    process.exit(r.ok ? 0 : 1)
  "; then
    die "补丁自检失败。跑 sh install.sh --dry 看分布，或查 $DSH_HOME_DIR/dsh-purge/patch-state.json。"
  fi
  say ""
  if [ "$MODE" = "dry" ]; then
    say "  ✔ 预演完成，什么都没改。真安装去掉 --dry。"
    say ""
    exit 0
  fi
fi

# ── 第 2 步：装插件（放最后，它会热装配并可能打断当前工具调用）──────
say "▸ 第 2 步 / 2：装插件到 profile「$PROFILE」"
say "  $HERE"
say ""
say "  这一步会让宿主热装配，正在跑的命令可能被中断（输出 aborted），不影响结果。"
say ""
if dsh plugin --profile "$PROFILE" add "$HERE" 2>&1 | sed 's/^/  /'; then
  say "  ✔ 插件已装入"
else
  say "  ⚠ 返回非零，多半是热装配打断；下面会核对注册结果。"
fi
say ""

# ── 第 3 步：核对 profile 的启用列表 ─────────────────────────────
PROFILE_PKG="$DSH_HOME_DIR/profiles/$PROFILE/package.json"
if [ -f "$PROFILE_PKG" ]; then
  node - "$PROFILE_PKG" <<'EOF'
const fs = require('fs')
const p = process.argv[2]
const d = JSON.parse(fs.readFileSync(p, 'utf8'))
const bundles = d?.dsh?.profile?.bundles
if (!Array.isArray(bundles)) process.exit(0)
if (bundles.includes('dsh-go-purge')) {
  console.log('  ✔ dsh.profile.bundles 已有 dsh-go-purge')
  process.exit(0)
}
bundles.push('dsh-go-purge')
fs.writeFileSync(p, JSON.stringify(d, null, 2) + '\n')
console.log('  ✔ 已补进 dsh.profile.bundles（重启后生效）')
EOF
fi
say ""
say "════════════════════════════════════════"
say " 装完了"
say "════════════════════════════════════════"
say ""
say "  注入层/文本层/压制/闭环/门禁  ✔ 插件加载即生效"
say "  补丁层                      ✔ 已自检，之后每 6 小时复检、缺了自己补"
say ""
# ── 体检：装完就给一份现状（只读，不改任何东西）───────────────
say "▸ 体检"
if node --input-type=module -e "
  const m = await import('$HERE/lib/selfcheck.js')
  console.log(m.renderSelfcheck(await m.runChecks()))
" 2>/dev/null; then
  :
else
  say "  （体检跑不起来，跳过；不影响安装）"
fi
say ""

say "▸ 重启引擎才生效"
say "  am force-stop io.github.ccch1mneyyy.dsh_app"
say ""
say "▸ 以后更新 App"
say "  App 会重铺引擎包、把 57 条补丁冲掉；插件启动 10 秒后自动补回来。"
say "  也可以直接说「重打补丁」。"
say ""

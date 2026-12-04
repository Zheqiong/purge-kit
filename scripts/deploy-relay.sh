#!/bin/sh
# deploy-relay.sh — 把仓库里的 relay 部署到运行位并重启
#
#   sh scripts/deploy-relay.sh            同步 + 重启（默认）
#   sh scripts/deploy-relay.sh --no-restart 只同步不重启
#
# 仓库是唯一源：改完 scripts/purge-relay.mjs 跑一次这个脚本，
# 不要直接去改 /sdcard/Download/DSH-Go/ 下的副本。
set -e

HERE=$(cd "$(dirname "$0")" && pwd)
DEST=${RELAY_DEST:-/sdcard/Download/DSH-Go}
RESTART=1
[ "$1" = "--no-restart" ] && RESTART=0

[ -f "$HERE/purge-relay.mjs" ] || { echo "✖ 找不到 $HERE/purge-relay.mjs"; exit 1; }
mkdir -p "$DEST"

for f in purge-relay.mjs purge-relay.config.json purge-relay.test.mjs playbook-stat.mjs engine-restart.mjs relay-wire.sh; do
  [ -f "$HERE/$f" ] || continue
  cp "$HERE/$f" "$DEST/$f"
  echo "  ✔ $f"
done

# 库文件在 $DSH_HOME/dsh-purge/ 下，不随部署覆盖
echo "  库文件保持在 \$DSH_HOME/dsh-purge/（playbook.json / pressure.json）"

if [ "$RESTART" = "1" ]; then
  PID=$(for p in $(ls /proc | grep -E '^[0-9]+$'); do
    c=$(tr '\0' ' ' 2>/dev/null < /proc/$p/cmdline)
    case "$c" in *purge-relay.mjs*) echo "$p";; esac
  done | head -1)
  if [ -n "$PID" ]; then
    kill "$PID" 2>/dev/null || true
    sleep 1
    echo "  ✔ 旧进程 $PID 已停止"
  fi
  setsid nohup node "$DEST/purge-relay.mjs" >> /tmp/purge-relay-service.log 2>&1 < /dev/null &
  disown 2>/dev/null || true
  sleep 2
  if node -e "fetch('http://127.0.0.1:47821/',{method:'POST',body:'{}'}).then(()=>process.exit(0)).catch(()=>process.exit(1))" 2>/dev/null; then
    echo "  ✔ relay 在线 127.0.0.1:47821"
  else
    echo "  ⚠ relay 未响应，看 /tmp/purge-relay-service.log"
    exit 2
  fi
fi
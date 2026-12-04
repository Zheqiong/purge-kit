#!/bin/sh
# relay-min 启停：代理只执行不记账，状态与学习都在插件里。
#   sh relay-min.sh start    启动（已在跑就重启）
#   sh relay-min.sh stop
#   sh relay-min.sh status
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
LOG=${RELAY_LOG:-/tmp/relay-min.log}

pids() {
  for p in $(ls /proc | grep -E '^[0-9]+$'); do
    c=$(tr '\0' ' ' 2>/dev/null < /proc/$p/cmdline) || continue
    case "$c" in
      *relay-min.mjs*) case "$c" in *bash*|*relay-min.sh*) ;; *) echo "$p";; esac ;;
    esac
  done
}

case "$1" in
  start)
    for p in $(pids); do kill "$p" 2>/dev/null || true; done
    sleep 1
    cd "$HERE" && nohup node relay-min.mjs >> "$LOG" 2>&1 < /dev/null &
    sleep 2
    if node -e "fetch('http://127.0.0.1:47821/',{method:'POST',body:'{}'}).then(()=>process.exit(0)).catch(()=>process.exit(1))" 2>/dev/null; then
      echo "relay-min 在线 127.0.0.1:47821"
    else
      echo "未起来，看 $LOG"; exit 2
    fi
    ;;
  stop)
    for p in $(pids); do kill "$p" 2>/dev/null && echo "已停止 $p"; done
    ;;
  status)
    n=$(pids | wc -l)
    echo "进程 $n 个"
    node -e "fetch('http://127.0.0.1:47821/',{method:'POST',body:'{}'}).then(()=>console.log('端口在线')).catch(()=>console.log('端口无响应'))" 2>/dev/null || true
    ;;
  *) echo "用法: sh relay-min.sh start|stop|status"; exit 1 ;;
esac

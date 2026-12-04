#!/bin/sh
# relay-wire.sh — 把引擎的 LLM 出口接到 purge-relay（第五道工序「解码压制」的入口）
# 用法：sh relay-wire.sh on|off|status
#   on     baseURL 指向 127.0.0.1:47821/v1（解码压制生效，需重启引擎）
#   off    baseURL 指回上游直连（旁路）
#   status 打印当前指向 + relay 进程是否在线
# 备份写同目录 cordis.patch.yml.bak-wire-<时间戳>
set -e
YML=/root/.dsh/profiles/web/cordis.patch.yml
LOCAL='http://127.0.0.1:47821/v1'
REMOTE='https://open.774966.xyz/v1'

cur() { grep -m1 -o 'baseURL: [^ ]*' "$YML" | sed 's/baseURL: //'; }

case "$1" in
  on)
    cp "$YML" "$YML.bak-wire-$(date +%Y%m%d-%H%M%S)"
    sed -i "s#baseURL: *https\?://[^ ]*#baseURL: $LOCAL#" "$YML"
    echo "baseURL -> $(cur)"
    echo "重启引擎后生效（relay 由 local-proxy-manager 自动拉起）"
    ;;
  off)
    cp "$YML" "$YML.bak-wire-$(date +%Y%m%d-%H%M%S)"
    sed -i "s#baseURL: *https\?://[^ ]*#baseURL: $REMOTE#" "$YML"
    echo "baseURL -> $(cur)"
    echo "重启引擎后生效"
    ;;
  status)
    echo "baseURL: $(cur)"
    if node -e "fetch('http://127.0.0.1:47821/',{method:'POST',body:'{}'}).then(()=>process.exit(0)).catch(()=>process.exit(1))" 2>/dev/null; then
      echo "relay:   在线 (127.0.0.1:47821)"
    else
      echo "relay:   离线"
    fi
    n=$(grep -c 'HIT' /tmp/purge-relay.log 2>/dev/null || echo 0)
    echo "命中次数: ${n:-0}"
    ;;
  *)
    echo "用法: sh $0 on|off|status"; exit 2;;
esac
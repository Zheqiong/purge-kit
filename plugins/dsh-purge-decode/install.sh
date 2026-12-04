#!/bin/sh
# 安装 dsh-purge-decode 到 profile。
#   sh install.sh              默认 profile web
#   sh install.sh --profile x
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
PROFILE=web
while [ $# -gt 0 ]; do
  case "$1" in
    --profile) PROFILE=$2; shift 2 ;;
    --profile=*) PROFILE=${1#--profile=}; shift ;;
    -h|--help) sed -n '2,4p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf '✖ 不认识的参数：%s\n' "$1" >&2; exit 1 ;;
  esac
done
command -v dsh >/dev/null 2>&1 || { echo "✖ 找不到 dsh 命令"; exit 1; }
dsh plugin --profile "$PROFILE" add "$HERE"
node - "$HOME/.dsh/profiles/$PROFILE/package.json" <<'NODE'
const fs = require('fs')
const p = process.argv[2]
const d = JSON.parse(fs.readFileSync(p, 'utf8'))
const b = d?.dsh?.profile?.bundles
if (Array.isArray(b) && !b.includes('dsh-purge-decode')) {
  b.push('dsh-purge-decode')
  fs.writeFileSync(p, JSON.stringify(d, null, 2) + '\n')
  console.log('  ✔ 已补进 dsh.profile.bundles（重启后生效）')
}
NODE
echo "装好了：重启引擎后生效"

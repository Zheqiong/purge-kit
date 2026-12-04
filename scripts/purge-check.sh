#!/bin/sh
# 破甲自检（旧入口保留）：实际逻辑在 purge-check.mjs，走插件自己的模块。
#   sh scripts/purge-check.sh           人看的摘要
#   sh scripts/purge-check.sh --json    结构化输出
exec node "$(dirname "$0")/purge-check.mjs" "$@"

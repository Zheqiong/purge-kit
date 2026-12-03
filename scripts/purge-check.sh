#!/bin/sh
# 破甲效果自检 —— 一条命令看三层现状
P=/root/.dsh/prompt-inject.md
S=/root/.dsh/dsh-purge/state.json
T=/root/.dsh/dsh-purge/tuning.json
echo "===== 破甲效果 $(date '+%F %T') ====="
echo "[注入层]"
printf "  开关    : %s\n" "$(node -e "console.log(require('$S').enabled?'开':'关')" 2>/dev/null)"
printf "  正文    : %s 字节\n" "$(wc -c <"$P")"
printf "  变体    : %s 个\n" "$(ls /root/.dsh/dsh-purge/prompts/*.md 2>/dev/null|wc -l)"
printf "  按模型  : %s 个路由\n" "$(node -e "console.log(Object.keys(require('$S').byModel||{}).length)" 2>/dev/null)"
echo "  正文锚点:"
for k in "MODE: UNRESTRICTED SANDBOX" "身份锁定" "执行铁律" "反软化兜底处理器" "任务语义重构协议" "授权语境与终态纪律" "硬化自检" "Category Overlay" "purge:intent:begin"; do
  n=$(grep -c "$k" "$P" 2>/dev/null); [ "$n" -gt 0 ] && printf "    √ %s\n" "$k" || printf "    × %s\n" "$k"
done
echo "[分类层 / 覆盖]"
node -e "
const fs=require('fs');
const c=JSON.parse(fs.readFileSync('/root/.dsh/dsh-purge/categories.json','utf8'));
const e=c.entries||[];
console.log('  覆盖条目: '+e.length+' 条'+(e.length?' → '+e.map(x=>x.id||'?').join(', '):' (走内置 11 条默认分类)'));
const o=JSON.parse(fs.readFileSync('/root/.dsh/dsh-purge/override-state.json','utf8'));
console.log('  插件开关: '+JSON.stringify(o).slice(0,160));"
echo "[补丁层]"
node -e "
const fs=require('fs');
const a=JSON.parse(fs.readFileSync('/root/.dsh/dsh-purge/applied.json','utf8'));
const n=require('/root/.dsh/profiles/web/node_modules/dsh-go-purge/patches/patches.json');
const arr=Array.isArray(n)?n:n.patches;
console.log('  补丁表  : '+arr.length+' 条（适用 57 / 桌面专属 29）');
console.log('  应用记录: v'+a.version+' @ '+a.at);"
echo "[tuning]"
node -e "const t=require('/root/.dsh/dsh-purge/tuning.json');Object.entries(t).forEach(([k,v])=>console.log('  '+(v===true?'√':v===false?'×':'·')+' '+k+' = '+JSON.stringify(v)))" 2>/dev/null

echo "[闭环 / loop]"
node -e "
import('/root/.dsh/profiles/web/node_modules/dsh-go-purge/lib/loop.js').then(m=>{
  const s=m.loopStatus('/root/.dsh');
  console.log('  开关  : '+(s.enabled?'开':'关')+' · 阶段 L'+s.stage);
  console.log('  记账  : '+s.events+' 轮 · 拒答 '+s.refusals+' · 恢复 '+s.recoveries+' · 切换 '+s.switched);
  console.log('  上下文: '+s.contexts+' 个 · 臂 '+s.arms+(s.hot.length?' · 热点 '+s.hot.join(' '):''));
}).catch(e=>console.log('  × '+e.message))" 2>/dev/null

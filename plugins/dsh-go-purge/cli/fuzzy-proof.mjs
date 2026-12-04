#!/usr/bin/env node
/**
 * fuzzy-proof —— 证明两件事，用真实数据：
 *   1. 旧逻辑把「格式漂移」静默误判成「已打过」（pat 不在了 = 认为打上了）
 *   2. 加上 fuzzy 兜底后，同样的情况会被正确识别为「还没打」，能被 apply 补上
 *
 * 只读：不写宿主文件。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPatches, detectRoot, listPkgs, candidatesFor, relOf, editsOf, isRegexEdit } from "../patches/lib/core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.resolve(HERE, "..");

// 旧版 isDone（改之前的实现），用来对照
function isDoneOld(e, text) {
  const rep = e.rep || "";
  if (isRegexEdit(e)) return !new RegExp(e.re.source, e.re.flags).test(text);
  if (rep === e.pat) return true;
  if (rep !== "" && rep.includes(e.pat)) return text.includes(rep);
  return !text.includes(e.pat);
}
// 新版：精确不中时用 fuzzy 再认一次
function isDoneNew(e, text) {
  const rep = e.rep || "";
  if (isRegexEdit(e)) return !new RegExp(e.re.source, e.re.flags).test(text);
  if (rep === e.pat) return true;
  if (rep !== "" && rep.includes(e.pat)) return text.includes(rep);
  if (text.includes(e.pat)) return false;
  return !(e.fuzzy && new RegExp(e.fuzzy).test(text));
}

const MUT = {
  去分号: (t) => t.replace(/;/g, ""),
  引号互换: (t) => t.replace(/"/g, "\u0000").replace(/'/g, '"').replace(/\u0000/g, "'"),
  空白压缩: (t) => t.replace(/[ \t]*\r?\n\s*/g, " ").replace(/[ \t]{2,}/g, " "),
};

const root = detectRoot();
const pkgs = listPkgs(root);
const patches = loadPatches(path.join(KIT, "patches", "patches.json"));
const textCache = new Map();

let checked = 0, silentOld = 0, caughtNew = 0, fuzzyFixable = 0;
const perMode = {};
const samples = [];

for (const p of patches) {
  const rel = relOf(p).join("/");
  let file = null, text = null;
  for (const pkg of candidatesFor(p, pkgs)) {
    const f = path.join(root, pkg, rel);
    if (fs.existsSync(f)) { file = f; text = fs.readFileSync(f, "utf8"); break; }
  }
  if (!text) continue;
  // 反向还原，拿回未打补丁的样例文本
  let base = text;
  for (const e of editsOf(p).sort(() => 0)) {
    if (!isRegexEdit(e) && e.rep && e.pat && e.rep !== e.pat && base.includes(e.rep)) {
      base = base.split(e.rep).join(e.pat);
    }
  }
  for (const e of editsOf(p)) {
    if (isRegexEdit(e) || !e.pat) continue;
    if (!base.includes(e.pat)) continue;   // 只测当前真的在用的锚点
    checked++;
    for (const [name, fn] of Object.entries(MUT)) {
      const t = fn(base);
      perMode[name] ||= { checked: 0, silentOld: 0, caughtNew: 0 };
      perMode[name].checked++;
      const doneOld = isDoneOld(e, t);
      const doneNew = isDoneNew(e, t);
      // 旧逻辑说「已打过」，但其实原文根本没被替换 → 静默漏打
      if (doneOld && !doneNew) {
        perMode[name].silentOld++;
        silentOld++;
        if (samples.length < 5) samples.push(`#${p.id} ${p.name} · ${name} · ${String(e.pat).replace(/\s+/g, " ").slice(0, 60)}`);
      }
      if (doneOld && !doneNew && e.fuzzy) { perMode[name].caughtNew++; caughtNew++; fuzzyFixable++; }
    }
  }
}

console.log(`测了 ${checked} 条在用锚点 × ${Object.keys(MUT).length} 种变异`);
console.log("");
console.log("变异类型      被测   旧逻辑静默漏打   新逻辑识别出");
for (const [k, v] of Object.entries(perMode)) {
  console.log(`${k.padEnd(12)} ${String(v.checked).padStart(5)}   ${String(v.silentOld).padStart(11)}   ${String(v.caughtNew).padStart(10)}`);
}
console.log("");
console.log(`合计：旧逻辑静默漏打 ${silentOld} 次，其中 fuzzy 能救回 ${fuzzyFixable} 次`);
console.log("");
console.log("样例（改了格式就会漏打、但日志显示 applied）:");
for (const s of samples) console.log("  " + s);
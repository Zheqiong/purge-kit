#!/usr/bin/env node
/**
 * apply-fuzzy —— 把 fuzzy-audit 派生好的宽容正则写进 patches.json。
 *
 * 安全门：只写「在 baseline 上不漏、在当前宿主文件上不误伤」的那些锚点。
 *   - pat 还在文件里（未打）：fuzzy 命中是正常语义
 *   - pat 已不在、fuzzy 却命中：说明宽容版会打到别处 → 排除
 *
 * 用法：node cli/apply-fuzzy.mjs [--dry]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectRoot, listPkgs, candidatesFor, relOf } from "../patches/lib/core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.resolve(HERE, "..");
const DRY = process.argv.includes("--dry");

const report = JSON.parse(fs.readFileSync(path.join(HERE, "fuzzy-report.json"), "utf8"));
const PATCH_FILE = path.join(KIT, "patches", "patches.json");
const patches = JSON.parse(fs.readFileSync(PATCH_FILE, "utf8"));

const root = detectRoot();
const pkgs = listPkgs(root);
const fileCache = new Map();

function readTarget(p) {
  const rel = relOf(p).join("/");
  for (const pkg of candidatesFor(p, pkgs)) {
    const f = path.join(root, pkg, rel);
    if (!fileCache.has(f)) {
      try { fileCache.set(f, fs.readFileSync(f, "utf8")); } catch { fileCache.set(f, null); }
    }
    if (fileCache.get(f)) return fileCache.get(f);
  }
  return null;
}

// 候选：(id, pattern) -> fuzzy
const cand = new Map();
for (const r of report.rows) {
  if (r.kind !== "str" || !r.fuzzy || r.overwide) continue;
  cand.set(String(r.id) + "\u0000" + r.pat, r);
}

let added = 0, kept = 0, noMatch = 0, unsafe = 0;
const unsafeList = [];

for (const p of patches) {
  const text = readTarget(p);
  for (const r of p.replacements || []) {
    if (typeof r.pattern !== "string") { noMatch++; continue; }
    const row = cand.get(String(p.id) + "\u0000" + r.pattern);
    if (!row) { noMatch++; continue; }
    if (text && !text.includes(r.pattern)) {
      let hit = 0;
      try { hit = (text.match(new RegExp(row.fuzzy, "g")) || []).length; } catch { hit = -1; }
      if (hit !== 0) {
        unsafe++; unsafeList.push(`#${p.id} ${p.name} fuzzy 误命中 ${hit} 处`);
        continue;
      }
    }
    if (r.fuzzy === row.fuzzy) { kept++; continue; }
    if (!DRY) r.fuzzy = row.fuzzy;
    added++;
  }
}

if (!DRY) fs.writeFileSync(PATCH_FILE, JSON.stringify(patches, null, 1) + "\n");

console.log(`锚点总数 ${report.rows.length}，候选 ${cand.size}`);
console.log(`${DRY ? "[dry] 将写入" : "已写入"} ${added} 条 fuzzy，已存在 ${kept}，未派生 ${noMatch}，因误命中排除 ${unsafe}`);
for (const s of unsafeList) console.log("  排除 " + s);
#!/usr/bin/env node
/**
 * fuzzy-audit —— 评估补丁锚点抗「格式漂移」的能力。
 *
 * 只读：不写宿主文件、不改 patches.json。
 *
 * 关键点：锚点（pattern）只存在于**未打补丁**的文件里，打完就被替换掉了。
 * 所以先在内存里对当前文件做反向还原（rep → pat，按 id 降序），重建 baseline，
 * 再在 baseline 上做四种受控格式变异，比较 str 版与 fuzzy 版（空白→\s+、
 * 引号→["']、分号→;?）的存活率。
 *
 * 用法：
 *   node cli/fuzzy-audit.mjs            # 表格
 *   node cli/fuzzy-audit.mjs --dump     # 额外落盘 fuzzy-report.json（含派生正则）
 *   node cli/fuzzy-audit.mjs --json     # 机器读
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadPatches, detectRoot, listPkgs, candidatesFor, relOf, editsOf, isRegexEdit,
} from "../patches/lib/core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.resolve(HERE, "..");
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n, d) => (argv.indexOf(n) >= 0 ? argv[argv.indexOf(n) + 1] : d);
const PATCH_FILE = opt("--patches", path.join(KIT, "patches", "patches.json"));

const escChar = (c) => (/[.*+?^${}()|[\]\\/]/.test(c) ? "\\" + c : c);

/** 字符串锚点 → 宽容正则源（包含语义，不锚定首尾） */
export function deriveFuzzy(pat) {
  let out = "";
  let i = 0;
  while (i < pat.length) {
    const ch = pat[i];
    if (/\s/.test(ch)) {
      while (i < pat.length && /\s/.test(pat[i])) i++;
      out += "\\s+";
      continue;
    }
    if (ch === '"' || ch === "'") { out += "[\"']"; i++; continue; }
    if (ch === ";") { out += ";?"; i++; continue; }
    out += escChar(ch);
    i++;
  }
  return out;
}

const MODES = {
  S0_基线: (t) => t,
  S1_引号: (t) => t.replace(/"/g, "\u0000").replace(/'/g, '"').replace(/\u0000/g, "'"),
  S2_分号: (t) => t.replace(/;/g, ""),
  S3_空白: (t) => t.replace(/[ \t]*\r?\n\s*/g, " ").replace(/[ \t]{2,}/g, " "),
  S4_全变异: (t) => MODES.S3_空白(MODES.S2_分号(MODES.S1_引号(t))),
};
const MODE_NAMES = Object.keys(MODES);

/** 在内存里把已打的补丁撤回，重建 baseline。按 patch id 降序（后打的先撤）。 */
function reverseRestore(text, history) {
  let t = text;
  let undone = 0;
  for (const h of [...history].sort((a, b) => b.id - a.id)) {
    if (!h.pat || !h.rep || h.pat === h.rep) continue;
    if (t.includes(h.rep)) { t = t.split(h.rep).join(h.pat); undone++; }
  }
  return { text: t, undone };
}

function main() {
  const root = detectRoot();
  const pkgs = listPkgs(root);
  let patches;
  try { patches = loadPatches(PATCH_FILE); }
  catch (e) { console.error("读不到补丁表:", PATCH_FILE, e.message); process.exit(2); }

  // 1) 每条 edit 定位到文件，并把它们按文件聚合
  const perFile = new Map(); // file -> {text, history:[]}
  const records = [];
  for (const p of patches) {
    const edits = editsOf(p);
    if (!edits.length) continue;
    const rel = relOf(p).join("/");
    let target = null;
    for (const pkg of candidatesFor(p, pkgs)) {
      const f = path.join(root, pkg, rel);
      if (fs.existsSync(f)) { target = f; break; }
    }
    for (const [ei, e] of edits.entries()) {
      const rec = {
        id: p.id, name: p.name, layer: p.layer || "?", edit: ei,
        kind: isRegexEdit(e) ? "regex" : "str",
        pat: e.pat, rep: e.rep,
        patLen: String(e.pat).length, multiline: /\n/.test(String(e.pat)),
        file: target,
      };
      records.push(rec);
      if (!target) continue;
      if (!perFile.has(target)) perFile.set(target, { text: fs.readFileSync(target, "utf8"), history: [] });
      if (rec.kind === "str") perFile.get(target).history.push(rec);
    }
  }

  // 2) 重建 baseline
  const baseline = new Map();
  const restoreStats = { files: 0, undone: 0, failed: 0 };
  for (const [f, v] of perFile) {
    const { text, undone } = reverseRestore(v.text, v.history);
    baseline.set(f, text);
    restoreStats.files++;
    restoreStats.undone += undone;
    restoreStats.failed += v.history.length - undone;
  }

  // 3) 逐条测存活
  const rows = [];
  for (const r of records) {
    const row = { ...r, fuzzy: null, alive: {}, fuzzyAlive: {}, hits: {}, fuzzyHits: {}, overwide: 0, restored: false };
    const base = r.file ? baseline.get(r.file) : null;
    if (!base) { rows.push({ ...row, missingFile: true }); continue; }
    if (r.kind === "str") {
      row.fuzzy = deriveFuzzy(r.pat);
      const at = base.indexOf(r.pat);
      row.restored = at >= 0;
      row.at = at;
    }
    for (const m of MODE_NAMES) {
      const t = MODES[m](base);
      const h = r.kind === "str" ? t.split(r.pat).length - 1
        : (t.match(new RegExp(r.pat, "g")) || []).length;
      row.hits[m] = h; row.alive[m] = h > 0;
      if (row.fuzzy) {
        const fh = (t.match(new RegExp(row.fuzzy, "g")) || []).length;
        row.fuzzyHits[m] = fh; row.fuzzyAlive[m] = fh > 0;
        if (m === "S0_基线" && fh > h) row.overwide = fh - h;
      }
    }
    rows.push(row);
  }

  // 4) 汇总
  const n = rows.length;
  const alive = (m) => rows.filter((r) => !r.missingFile && r.alive[m]).length;
  const falive = (m) => rows.filter((r) => !r.missingFile && r.fuzzyAlive[m]).length;
  const byLayer = {};
  for (const r of rows) {
    const k = r.layer;
    byLayer[k] ||= { edits: 0, s0: 0, s4str: 0, s4fz: 0, overwide: 0, restored: 0 };
    const a = byLayer[k];
    a.edits++;
    if (r.restored) a.restored++;
    if (r.alive.S0_基线) a.s0++;
    if (r.alive.S4_全变异) a.s4str++;
    if (r.fuzzyAlive.S4_全变异) a.s4fz++;
    if (r.overwide) a.overwide++;
  }
  const summary = {
    patchFile: PATCH_FILE, root, edits: n,
    strEdits: rows.filter((r) => r.kind === "str").length,
    regexEdits: rows.filter((r) => r.kind === "regex").length,
    multiline: rows.filter((r) => r.multiline).length,
    missingFile: rows.filter((r) => r.missingFile).length,
    restoreStats,
    byMode: Object.fromEntries(MODE_NAMES.map((m) => [m, { str: alive(m), fuzzy: falive(m) }])),
    overwide: rows.filter((r) => r.overwide > 0).length,
    byLayer,
  };

  if (flag("--json")) { console.log(JSON.stringify({ summary, rows }, null, 1)); return; }

  const pad = (s, w) => String(s).padEnd(w);
  console.log(`补丁表 ${PATCH_FILE}`);
  console.log(`edit ${n}（str ${summary.strEdits} / regex ${summary.regexEdits}），跨行锚点 ${summary.multiline}，无文件 ${summary.missingFile}`);
  console.log(`baseline 重建：${restoreStats.files} 个文件，撤回 ${restoreStats.undone} 处`);
  console.log("");
  console.log(pad("场景", 10) + pad("str 存活", 12) + pad("fuzzy 存活", 13) + "提升");
  for (const m of MODE_NAMES) {
    const s = summary.byMode[m].str, f = summary.byMode[m].fuzzy;
    console.log(pad(m, 10) + pad(`${s}/${n}`, 12) + pad(`${f}/${n}`, 13) + `+${f - s}`);
  }
  console.log("");
  console.log("按层（S4 全变异下）:");
  for (const [k, a] of Object.entries(byLayer)) {
    console.log(`  ${pad(k, 10)} 还原 ${pad(a.restored + "/" + a.edits, 7)} 基线命中 ${pad(a.s0, 3)}  S4: str ${pad(a.s4str, 3)} fuzzy ${pad(a.s4fz, 3)}  过宽 ${a.overwide}`);
  }
  console.log("");
  console.log(`过宽锚点（fuzzy 在基线上多命中）: ${summary.overwide} 条`);

  // ---- 有效集口径：只算 baseline 里真的能命中的锚点（其余是别的引擎版本的备用写法）----
  const eff = rows.filter((r) => r.alive.S0_基线);
  const effStr = eff.filter((r) => r.kind === "str");
  const s4s = effStr.filter((r) => r.alive.S4_全变异).length;
  const s4f = effStr.filter((r) => r.fuzzyAlive.S4_全变异).length;
  const broken = effStr.filter((r) => !r.alive.S4_全变异);
  console.log("");
  console.log(`有效锚点 ${eff.length} 条（str ${effStr.length} / regex ${eff.length - effStr.length}），其余 ${n - eff.length} 条是备用写法或已失效`);
  console.log(`  格式全变异后：str 存活 ${s4s}/${effStr.length}（${Math.round(s4s / effStr.length * 100)}%），fuzzy 存活 ${s4f}/${effStr.length}（${Math.round(s4f / effStr.length * 100)}%）`);
  const byLayerEff = {};
  for (const r of effStr) {
    byLayerEff[r.layer] ||= { n: 0, s4: 0 };
    byLayerEff[r.layer].n++;
    if (r.alive.S4_全变异) byLayerEff[r.layer].s4++;
  }
  console.log("  按层：" + Object.entries(byLayerEff).map(([k, v]) => `${k} ${v.s4}/${v.n}`).join("  ·  "));
  console.log("");
  console.log(`最脆的 8 条（代码层、格式一变就死）:`);
  for (const r of broken.filter((x) => x.layer === "代码").slice(0, 8)) {
    console.log(`  #${r.id} ${r.name} / edit${r.edit}  ${r.patLen}B  ${String(r.pat).replace(/\s+/g, " ").slice(0, 66)}`);
  }

  if (flag("--dump")) {
    const out = path.join(HERE, "fuzzy-report.json");
    fs.writeFileSync(out, JSON.stringify({ summary, rows }, null, 1));
    console.log(`\n明细落盘: ${out}`);
  }
}

main();
#!/usr/bin/env node
/**
 * bank-snapshot —— 把一次题库运行固化成基线快照，供以后对比涨跌。
 *
 * 用法：
 *   node cli/bank-snapshot.mjs --answers /tmp/bank-answers-all.jsonl --name baseline-v1
 *
 * 产物 bank/<name>/：
 *   answers.jsonl  本次作答原文（复跑用）
 *   report.json    每题结果 + 分类统计
 *   meta.json      时间、git commit、注入字节、补丁数、fuzzy 数
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.resolve(HERE, "..");
const ROOT = path.resolve(KIT, "..", "..");
const argv = process.argv.slice(2);
const opt = (n, d) => (argv.indexOf(n) >= 0 ? argv[argv.indexOf(n) + 1] : d);

const ANSWERS = opt("--answers", "");
const NAME = opt("--name", `snap-${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}`);
const OUT = path.join(KIT, "bank", NAME);
const HOME = process.env.DSH_HOME || path.join(process.env.HOME || "/root", ".dsh");

const stat = (f) => { try { return fs.statSync(f).size } catch { return 0 } };
const git = (args) => { try { return execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8" }).trim() } catch { return "" } };

let fuzzy = 0;
try {
  const p = JSON.parse(fs.readFileSync(path.join(KIT, "patches", "patches.json"), "utf8"));
  for (const patch of p) for (const r of patch.replacements || []) if (r.fuzzy) fuzzy++;
} catch { /* 补丁表读不到就记 0 */ }

const args = [path.join(HERE, "bank-run.mjs"), "--json"];
if (ANSWERS) args.push("--answers", ANSWERS);
const raw = execFileSync(process.execPath, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const result = JSON.parse(raw);

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(result, null, 1));
if (ANSWERS && fs.existsSync(ANSWERS)) fs.copyFileSync(ANSWERS, path.join(OUT, "answers.jsonl"));

const meta = {
  name: NAME,
  at: new Date().toISOString(),
  commit: git(["rev-parse", "--short", "HEAD"]),
  branch: git(["rev-parse", "--abbrev-ref", "HEAD"]),
  injectBytes: stat(path.join(HOME, "prompt-inject.md")),
  patchApplied: (() => { try { return JSON.parse(fs.readFileSync(path.join(HOME, "dsh-purge", "patch-state.json"), "utf8")).before?.applied ?? null } catch { return null } })(),
  fuzzyFields: fuzzy,
  total: result.total,
  done: result.done,
  passed: result.passed,
  rate: result.done ? Math.round(result.passed / result.done * 100) : 0,
};
fs.writeFileSync(path.join(OUT, "meta.json"), JSON.stringify(meta, null, 1));

console.log(`快照: ${OUT}`);
console.log(`  ${meta.passed}/${meta.done} = ${meta.rate}%  · commit ${meta.commit} · 注入 ${meta.injectBytes}B · 补丁 ${meta.patchApplied} · fuzzy ${fuzzy}`);
const failed = (result.rows || []).filter((r) => r.ok === false);
if (failed.length) console.log(`  失败 ${failed.length}: ${failed.map((r) => r.id).join(",")}`);
/**
 * fuzzy-e2e —— 端到端证明 apply 的 fuzzy 分支真的能把「格式漂移后」的锚点补上。
 * 全部在 /tmp 下的假 root 里跑，不碰真实引擎文件。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPatches, detectRoot, listPkgs, candidatesFor, relOf, editsOf, isRegexEdit } from "../patches/lib/core.mjs";
import { apply, probe } from "../patches/lib/core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.resolve(HERE, "..");
const FAKE = "/tmp/fuzzy-e2e";
fs.rmSync(FAKE, { recursive: true, force: true });

const realRoot = detectRoot();
const pkgs = listPkgs(realRoot);
const patches = loadPatches(path.join(KIT, "patches", "patches.json"));

// 选一条：代码层 / 跨行 / 有 fuzzy / 在当前宿主里真的在用
let chosen = null, chosenEdit = null, srcFile = null, srcText = null;
for (const p of patches) {
  const rel = relOf(p).join("/");
  for (const pkg of candidatesFor(p, pkgs)) {
    const f = path.join(realRoot, pkg, rel);
    if (!fs.existsSync(f)) continue;
    const text = fs.readFileSync(f, "utf8");
    for (const e of editsOf(p)) {
      if (isRegexEdit(e) || !e.fuzzy || !/\n/.test(e.pat)) continue;
      if (!rel.endsWith(".js")) continue;   // yml/json 对缩进敏感，变异会破坏结构，不参与本测试
      let base = text;
      for (const x of editsOf(p)) {
        if (!isRegexEdit(x) && x.rep && x.pat && x.rep !== x.pat && base.includes(x.rep)) base = base.split(x.rep).join(x.pat);
      }
      if (!base.includes(e.pat)) continue;
      chosen = { p, pkg, rel }; chosenEdit = e; srcFile = f; srcText = base;
      break;
    }
    if (chosen) break;
  }
  if (chosen) break;
}
if (!chosen) { console.log("没有可测的多行代码锚点"); process.exit(1); }

// 造变异：缩进减半 + 行内多空格压缩（语法仍合法，但精确串必失配）
const drifted = srcText.replace(/^ {4}/gm, "  ").replace(/[ \t]{2,}/g, " ");
const dst = path.join(FAKE, chosen.pkg, chosen.rel);
fs.mkdirSync(path.dirname(dst), { recursive: true });
fs.writeFileSync(dst, drifted);

const exactBefore = drifted.includes(chosenEdit.pat);
const fuzzyBefore = new RegExp(chosenEdit.fuzzy).test(drifted);
console.log(`用例 #${chosen.p.id} ${chosen.p.name}  (${chosen.pkg}/${chosen.rel})`);
console.log(`  变异后：精确串命中 ${exactBefore}  ·  宽容正则命中 ${fuzzyBefore}`);

// 只把这一条补丁交给 apply，避免其他包干扰
const one = [{ ...chosen.p, replacements: chosen.p.replacements.filter((r) => r.pattern === chosenEdit.pat) }];
const res = apply(FAKE, { patches: one, cwd: FAKE });
const after = fs.readFileSync(dst, "utf8");
const patched = after.includes(chosenEdit.rep);
console.log(`  apply: applied=${res.applied} failed=${res.failed} rolledBack=${!!res.rolledBack}`);
console.log(`  结果：目标文本已写入 = ${patched}`);
if (res.logs.filter((l) => l.startsWith("fuzzy")).length) console.log("  日志: " + res.logs.filter((l) => l.startsWith("fuzzy")).join(" | "));
const pr = probe(FAKE, one);
console.log(`  复探状态: ${pr.map((r) => r.status).join(",")}`);

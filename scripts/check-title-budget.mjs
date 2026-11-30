#!/usr/bin/env node
// Fails if any prerendered page <title> exceeds TITLE_BUDGET (lib/seo.ts).
// Run after `next build`: scans .next/server/app/**/*.html.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const BUDGET = 60;
const root = join(process.cwd(), ".next", "server", "app");
if (!existsSync(root)) {
  console.error("check-title-budget: .next/server/app not found; run `next build` first");
  process.exit(2);
}
const decode = (s) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'");
const bad = [];
let n = 0;
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith(".html")) {
      const m = readFileSync(p, "utf8").match(/<title>([\s\S]*?)<\/title>/);
      if (!m) continue;
      n++;
      const t = decode(m[1]);
      if (t.length > BUDGET) bad.push(`${t.length} ${p.slice(root.length)} | ${t}`);
    }
  }
};
walk(root);
if (bad.length) {
  console.error(`check-title-budget: ${bad.length} title(s) over ${BUDGET} chars:\n${bad.join("\n")}`);
  process.exit(1);
}
console.log(`check-title-budget: ${n} titles, all <= ${BUDGET}`);

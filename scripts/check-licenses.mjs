// Offline license check of the PRODUCTION dependency closure (reads node_modules/*/package.json).
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const ALLOW = new Set(["MIT", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "BlueOak-1.0.0", "CC0-1.0", "Unlicense", "Python-2.0", "CC-BY-4.0", "MPL-2.0"]);
// LGPL libvips: optional native binaries of sharp (pulled by next for next/image). EMBER has no image routes,
// the standalone trace does not include them, and they are dynamically linked, not modified.
const REVIEWED = { "@img/sharp-libvips-linux-x64": "LGPL-3.0-or-later", "@img/sharp-libvips-linuxmusl-x64": "LGPL-3.0-or-later" };
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const seen = new Map();

function find(name, from) {
  let dir = from;
  for (;;) {
    const p = path.join(dir, "node_modules", name, "package.json");
    if (fs.existsSync(p)) return p;
    const up = path.dirname(dir);
    if (up === dir || dir.length < root.length) return null;
    dir = up;
  }
}
function visit(name, from) {
  const p = find(name, from);
  if (!p) return; // optional / platform-specific package not installed
  const j = JSON.parse(fs.readFileSync(p, "utf8"));
  const key = `${j.name}@${j.version}`;
  if (seen.has(key)) return;
  seen.set(key, typeof j.license === "string" ? j.license : j.license?.type ?? (j.licenses ?? []).map((l) => l.type).join(" OR ") ?? "UNKNOWN");
  for (const d of Object.keys({ ...j.dependencies, ...j.optionalDependencies })) visit(d, path.dirname(p));
}
for (const d of Object.keys(pkg.dependencies)) visit(d, root);

const bad = [];
for (const [k, lic] of seen) {
  const ids = (lic || "UNKNOWN").replace(/[()]/g, "").split(/\s+(?:OR|AND)\s+/);
  const ok = ids.some((i) => ALLOW.has(i.trim()));
  const name = k.slice(0, k.lastIndexOf("@"));
  if (!ok && !REVIEWED[name]) bad.push(`${k}: ${lic}`);
}
const counts = {};
for (const l of seen.values()) counts[l] = (counts[l] ?? 0) + 1;
console.log(`${seen.size} production packages`, JSON.stringify(counts));
if (bad.length) { console.error("NOT ALLOWED:\n" + bad.join("\n")); process.exit(1); }
console.log("license check OK");

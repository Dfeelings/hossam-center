#!/usr/bin/env node
// Frontend Standard V1.0 compliance check. Read-only, no dependencies, Node >= 20.
// Usage: node frontend-standard/check.mjs <project-dir> [--json]
// Exit 0 = all MANDATORY checks pass, 1 = a mandatory check fails, 2 = usage error.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const SKIP = new Set(["node_modules", ".next", ".git", "dist", "out", "coverage", "test-results", "playwright-report", ".turbo"]);
const SRC_EXT = /\.(tsx?|jsx?|mjs|mts)$/;
const NON_RUNTIME = /(^|\/)(tests?|e2e|__tests__|scripts|docs)\/|\.(test|spec)\.[a-z]+$/;

function walk(dir, root = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, root, out);
    else if (SRC_EXT.test(e.name)) out.push(path.relative(root, p));
  }
  return out;
}
const read = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };
const exists = (root, ...rels) => rels.some((r) => fs.existsSync(path.join(root, r)));
// tsconfig may contain comments and trailing commas.
const parseJsonc = (t) => JSON.parse(t.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, s) => s ?? "").replace(/,(\s*[}\]])/g, "$1"));

export function check(root) {
  const files = walk(root);
  const runtime = files.filter((f) => !NON_RUNTIME.test(f));
  const pkg = JSON.parse(read(path.join(root, "package.json")) ?? "{}");
  const scripts = pkg.scripts ?? {};
  let ts = {};
  try { ts = parseJsonc(read(path.join(root, "tsconfig.json")) ?? "{}").compilerOptions ?? {}; } catch { ts = {}; }
  const text = (f) => read(path.join(root, f)) ?? "";
  const usesFeelStack = runtime.some((f) => /FEELSTACK_|feelstack\.dfeelings\.com/.test(text(f)));
  // A client component "calls FeelStack" if it names the CMS itself OR imports a runtime binding from a module that does
  // (v1.0.1 fix: the first version missed `import { getPosts } from "@/lib/api"` where lib/api.ts holds the CMS URL).
  // CMS API signals only (an ImageKit endpoint or a constant named FEELSTACK_* is not a CMS call).
  // v1.0.2: a plain homepage link literal ("https://feelstack.dfeelings.com/") is not an API signal; a bare origin
  // constant or any path under the host still is.
  const CMS = /FEELSTACK_API|feelstack\.dfeelings\.com(?!\/["'`])/;
  const resolveImport = (from, spec) => {
    const bases = spec.startsWith("@/") ? [path.join("src", spec.slice(2)), spec.slice(2)] : spec.startsWith(".") ? [path.join(path.dirname(from), spec)] : [];
    for (const b of bases) for (const ext of ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", "/index.ts", "/index.tsx"]) if (fs.existsSync(path.join(root, b + ext)) && fs.statSync(path.join(root, b + ext)).isFile()) return b + ext;
    return null;
  };
  // Local names of runtime (non-type) bindings in an import clause: `D, { a, b as c, type T }`, `* as ns`.
  const localNames = (clause) => {
    const names = [];
    const ns = clause.match(/\*\s+as\s+(\w+)/); if (ns) names.push(ns[1]);
    const def = clause.match(/^\s*(\w+)\s*(,|$)/); if (def) names.push(def[1]);
    const braces = clause.match(/\{([\s\S]*)\}/);
    if (braces) for (const part of braces[1].split(",")) {
      const p = part.trim(); if (!p || p.startsWith("type ")) continue;
      names.push(p.split(/\s+as\s+/).pop().trim());
    }
    return names;
  };
  // Calls (not mere constant use) of runtime bindings imported from a module that names the CMS, or (v1.0.2,
  // indirect) from a module that itself calls such a binding, at any depth.
  const cmsMemo = new Map();
  const cmsCalling = (m) => {
    if (cmsMemo.has(m)) return cmsMemo.get(m);
    cmsMemo.set(m, false); // cycle guard
    const r = CMS.test(text(m)) || callsCmsImport(m);
    cmsMemo.set(m, r);
    return r;
  };
  const callsCmsImport = (f) => [...text(f).matchAll(/^\s*import\s+(type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["']/gm)]
    .filter(([, typeOnly]) => !typeOnly)
    .some(([, , clause, spec]) => {
      const m = resolveImport(f, spec);
      if (!m || !cmsCalling(m)) return false;
      return localNames(clause).some((n) => new RegExp(`\\b${n}\\s*(\\.\\s*\\w+\\s*)?\\(`).test(text(f)));
    });
  const clientCms = runtime.filter((f) => /^\s*["']use client["']/m.test(text(f)) && (CMS.test(text(f)) || callsCmsImport(f)));
  const publicSecrets = runtime.filter((f) => /NEXT_PUBLIC_[A-Z0-9_]*(SECRET|TOKEN|PASSWORD|PRIVATE)/.test(text(f)));
  const locks = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb"].filter((l) => exists(root, l));
  const instr = (read(path.join(root, "CLAUDE.md")) ?? "") + (read(path.join(root, "AGENTS.md")) ?? "");
  const appDir = exists(root, "src/app") ? "src" : exists(root, "app") ? "." : null;
  const lib = appDir === "src" ? "src/lib" : "app/lib"; // root-app projects keep lib under app/ (allowed exception) or ./lib
  const libDirs = [lib, "lib"];

  // seo-kit is distributed by copying seo-kit/seo-kit.ts unchanged; a copy must byte-match a published version.
  const KIT_VERSIONS = JSON.parse(read(new URL("./seo-kit/versions.json", import.meta.url)) ?? "{}");
  const kitCopies = runtime.filter((f) => /^\/\/ seo-kit v\d+\.\d+\.\d+ /.test(text(f)));
  const kitTampered = kitCopies.filter((f) => {
    const v = text(f).match(/^\/\/ seo-kit v(\d+\.\d+\.\d+) /)[1];
    return KIT_VERSIONS[v] !== crypto.createHash("sha256").update(fs.readFileSync(path.join(root, f))).digest("hex");
  });

  const mandatory = {
    "M1 app-router": !!appDir && !exists(root, "pages", "src/pages"),
    "M2 ts-strict": ts.strict === true,
    "M3 eslint-flat": exists(root, "eslint.config.mjs", "eslint.config.js", "eslint.config.ts") && !exists(root, ".eslintrc", ".eslintrc.json", ".eslintrc.js", ".eslintrc.cjs"),
    "M4 scripts(build,lint,typecheck)": ["build", "lint", "typecheck"].every((s) => typeof scripts[s] === "string"),
    "M5 feelstack-boundary": !usesFeelStack || (libDirs.some((d) => exists(root, `${d}/feelstack`)) && clientCms.length === 0),
    "M6 no-public-secrets": publicSecrets.length === 0,
    "M7 one-lockfile+engines": locks.length === 1 && typeof pkg.engines?.node === "string",
    "M8 ai-instructions": /FRONTEND-STANDARD-V1/.test(instr),
    "M9 seo-kit-unmodified": kitTampered.length === 0,
  };
  const recommended = {
    "R1 lib/seo": libDirs.some((d) => exists(root, `${d}/seo`)),
    "R2 env module": libDirs.some((d) => exists(root, `${d}/env.ts`)),
    "R3 error+not-found": exists(root, `${appDir}/app/[locale]/error.tsx`, `${appDir}/app/[lang]/error.tsx`, `${appDir}/app/error.tsx`) && runtime.some((f) => /not-found\.tsx$/.test(f)),
    "R4 noUncheckedIndexedAccess": ts.noUncheckedIndexedAccess === true,
    "R5 test script": typeof scripts.test === "string",
    "R6 seo-kit": kitCopies.length > 0,
  };
  return { root, mandatory, recommended, details: { usesFeelStack, clientCms, publicSecrets, locks, kitCopies, kitTampered }, pass: Object.values(mandatory).every(Boolean) };
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname);
if (isMain) {
  const [dir, flag] = process.argv.slice(2);
  if (!dir || !fs.existsSync(path.join(dir, "package.json"))) { console.error("usage: check.mjs <project-dir-with-package.json> [--json]"); process.exit(2); }
  const r = check(path.resolve(dir));
  if (flag === "--json") console.log(JSON.stringify(r));
  else {
    for (const [k, v] of Object.entries(r.mandatory)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`);
    for (const [k, v] of Object.entries(r.recommended)) console.log(`${v ? "ok  " : "--  "}  ${k} (recommended)`);
    if (r.details.clientCms.length) console.log("client-side CMS calls:", r.details.clientCms.join(", "));
    if (r.details.kitTampered.length) console.log("seo-kit copies that match no published version:", r.details.kitTampered.join(", "));
    if (r.details.publicSecrets.length) console.log("NEXT_PUBLIC secret-like names:", r.details.publicSecrets.join(", "));
  }
  process.exit(r.pass ? 0 : 1);
}

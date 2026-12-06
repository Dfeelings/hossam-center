#!/usr/bin/env node
// Dependency audit gate (project-local copy; same policy in every portfolio project).
//   node scripts/ci/audit-gate.mjs            (package manager from the lockfile: npm or pnpm)
// FAILS (exit 1) on: any CRITICAL advisory in any dependency (prod or dev: dev tools run on CI runners and build
// hosts), or any HIGH advisory in a production dependency - unless that advisory is on security/audit-allowlist.json:
//   [{ "id": "GHSA-xxxx-xxxx-xxxx", "reason": "...", "owner": "...", "expires": "YYYY-MM-DD" }]  (max 30 days ahead)
// Expired, malformed or over-long allowlist entries FAIL. HIGH advisories only in dev dependencies are reported, not
// failed. Any audit tool error, empty or unparsable output FAILS CLOSED (exit 2). No blanket ignores exist.
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const deny = (msg) => { console.error(`::error::AUDIT_DENY ${msg}`); process.exit(2); };
const SEAMS = ["AUDIT_JSON_ALL", "AUDIT_JSON_PROD", "AUDIT_TODAY", "AUDIT_ALLOWLIST_FILE"];
if (process.env.CI === "true" && SEAMS.some((k) => process.env[k])) deny(`${SEAMS.join("/")} are test-only and must not be set when CI=true`);

const today = process.env.AUDIT_TODAY ?? new Date().toISOString().slice(0, 10);
const pm = fs.existsSync("pnpm-lock.yaml") ? "pnpm" : "npm";

function audit(prodOnly) {
  const seam = process.env[prodOnly ? "AUDIT_JSON_PROD" : "AUDIT_JSON_ALL"];
  if (seam) return fs.readFileSync(seam, "utf8");
  const args = pm === "pnpm" ? ["audit", "--json", ...(prodOnly ? ["--prod"] : [])] : ["audit", "--json", ...(prodOnly ? ["--omit=dev"] : [])];
  try {
    return execFileSync(pm, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 });
  } catch (e) {
    // npm/pnpm exit 1 when vulnerabilities are found; the JSON report is still on stdout.
    if (typeof e.stdout === "string" && e.stdout.trim()) return e.stdout;
    deny(`${pm} audit failed (status ${e.status}) with no report`);
  }
}

/** Map of advisory id -> { severity, packages:Set } from an npm (v7+) or pnpm/npm6-style audit report. */
function advisories(raw, label) {
  if (!raw || !raw.trim()) deny(`${label}: empty audit output`);
  let r;
  try { r = JSON.parse(raw); } catch { deny(`${label}: audit output is not JSON`); }
  if (!r || typeof r !== "object" || Array.isArray(r)) deny(`${label}: audit report is not an object`);
  if (r.error !== undefined) deny(`${label}: audit reported an error: ${JSON.stringify(r.error).slice(0, 200)}`);
  const out = new Map();
  const add = (id, severity, pkg) => {
    if (!id || !severity) return;
    const a = out.get(id) ?? { severity, packages: new Set() };
    a.packages.add(pkg);
    out.set(id, a);
  };
  if (r.vulnerabilities && typeof r.vulnerabilities === "object") {
    for (const [pkg, v] of Object.entries(r.vulnerabilities)) {
      for (const via of v.via ?? []) {
        if (typeof via === "object" && via) add(String(via.url ?? via.source).split("/").pop(), via.severity, via.name ?? pkg);
      }
    }
  } else if (r.advisories && typeof r.advisories === "object") {
    for (const a of Object.values(r.advisories)) add(a.github_advisory_id ?? String(a.url ?? a.id).split("/").pop(), a.severity, a.module_name);
  } else if (!r.metadata) {
    deny(`${label}: unrecognised audit report shape`);
  }
  return out;
}

function allowlist() {
  const file = process.env.AUDIT_ALLOWLIST_FILE ?? "security/audit-allowlist.json";
  if (!fs.existsSync(file)) return new Map();
  let list;
  try { list = JSON.parse(fs.readFileSync(file, "utf8")); } catch { deny(`${file} is not JSON`); }
  if (!Array.isArray(list)) deny(`${file} must be an array`);
  const max = new Date(Date.parse(today) + 30 * 864e5).toISOString().slice(0, 10);
  const m = new Map();
  for (const e of list) {
    if (!e || !/^GHSA-[\w-]+$/.test(e.id ?? "") || !e.reason || !e.owner || !/^\d{4}-\d{2}-\d{2}$/.test(e.expires ?? "")) deny(`${file}: entry needs id (GHSA-…), reason, owner, expires: ${JSON.stringify(e)}`);
    if (e.expires < today) { console.error(`::error::AUDIT_FAIL allowlist entry ${e.id} expired on ${e.expires}`); process.exitCode = 1; continue; }
    if (e.expires > max) deny(`${file}: ${e.id} expires ${e.expires}, more than 30 days ahead`);
    m.set(e.id, e);
  }
  return m;
}

const all = advisories(audit(false), "all dependencies");
const prod = advisories(audit(true), "production dependencies");
const allowed = allowlist();
let failed = process.exitCode === 1;
const report = (level, id, a, scope) => console.log(`${level} ${a.severity.toUpperCase()} ${id} (${[...a.packages].join(", ")}) [${scope}]`);
for (const [id, a] of all) {
  const inProd = prod.has(id);
  const blocking = a.severity === "critical" || (a.severity === "high" && inProd);
  if (!blocking) { if (a.severity === "high") report("AUDIT_WARN", id, a, "dev only"); continue; }
  if (allowed.has(id)) { report(`AUDIT_ALLOWED until ${allowed.get(id).expires}:`, id, a, inProd ? "prod" : "dev"); continue; }
  report("::error::AUDIT_FAIL", id, a, inProd ? "prod" : "dev");
  failed = true;
}
if (failed) process.exit(1);
console.log(`AUDIT_OK (${pm}; ${all.size} advisories total, none blocking)`);

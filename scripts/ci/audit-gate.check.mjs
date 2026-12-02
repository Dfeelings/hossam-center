// node --test scripts/ci/audit-gate.check.mjs  - fixtures proving scripts/ci/audit-gate.mjs fails closed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const GATE = path.join(path.dirname(fileURLToPath(import.meta.url)), "audit-gate.mjs");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-gate-"));
const write = (name, body) => { const p = path.join(dir, name); fs.writeFileSync(p, typeof body === "string" ? body : JSON.stringify(body)); return p; };
const npm = (vulns) => ({ auditReportVersion: 2, vulnerabilities: Object.fromEntries(vulns.map(([pkg, sev, id]) => [pkg, { severity: sev, via: [{ name: pkg, severity: sev, url: `https://github.com/advisories/${id}` }] }])), metadata: {} });
const pnpm = (advs) => ({ advisories: Object.fromEntries(advs.map(([pkg, sev, id], i) => [i, { module_name: pkg, severity: sev, github_advisory_id: id }])), metadata: {} });
const run = (all, prod, allow, today = "2026-12-02") => {
  const env = { ...process.env, CI: "", AUDIT_JSON_ALL: write("all.json", all), AUDIT_JSON_PROD: write("prod.json", prod), AUDIT_TODAY: today };
  if (allow !== undefined) env.AUDIT_ALLOWLIST_FILE = write("allow.json", allow); else env.AUDIT_ALLOWLIST_FILE = path.join(dir, "none.json");
  return spawnSync(process.execPath, [GATE], { env, encoding: "utf8", cwd: dir }).status;
};
const CRIT_DEV = ["cross-spawn", "critical", "GHSA-ghv9-86vm-4v8m"];
const HIGH = ["undici", "high", "GHSA-vxpw-j846-p89q"];

test("clean report passes", () => assert.equal(run(npm([]), npm([])), 0));
test("critical in a dev-only dependency fails", () => assert.equal(run(npm([CRIT_DEV]), npm([])), 1));
test("high in a production dependency fails", () => assert.equal(run(npm([HIGH]), npm([HIGH])), 1));
test("high only in dev dependencies is reported, not failed", () => assert.equal(run(npm([HIGH]), npm([])), 0));
test("moderate is not blocking", () => assert.equal(run(npm([["x", "moderate", "GHSA-aaaa-bbbb-cccc"]]), npm([["x", "moderate", "GHSA-aaaa-bbbb-cccc"]])), 0));
test("pnpm report shape is understood", () => assert.equal(run(pnpm([CRIT_DEV]), pnpm([])), 1));
test("allowlisted advisory with a reason, owner and future expiry passes", () =>
  assert.equal(run(npm([CRIT_DEV]), npm([]), [{ id: CRIT_DEV[2], reason: "no fix yet", owner: "ops", expires: "2026-12-20" }]), 0));
test("expired allowlist entry fails", () =>
  assert.equal(run(npm([CRIT_DEV]), npm([]), [{ id: CRIT_DEV[2], reason: "r", owner: "o", expires: "2026-12-01" }]), 1));
test("allowlist entry longer than 30 days is refused", () =>
  assert.equal(run(npm([CRIT_DEV]), npm([]), [{ id: CRIT_DEV[2], reason: "r", owner: "o", expires: "2027-06-01" }]), 2));
test("allowlist entry without reason/owner is refused", () => assert.equal(run(npm([]), npm([]), [{ id: CRIT_DEV[2], expires: "2026-12-20" }]), 2));
test("non-JSON, empty, error and odd-shaped reports fail closed", () => {
  for (const bad of ["not json", "", JSON.stringify({ error: { code: "ENOLOCK" } }), JSON.stringify([1])]) assert.equal(run(bad, npm([])), 2, bad);
});
test("test seams are refused in CI", () => {
  const r = spawnSync(process.execPath, [GATE], { env: { ...process.env, CI: "true", AUDIT_TODAY: "2026-12-02" }, encoding: "utf8", cwd: dir });
  assert.equal(r.status, 2);
});

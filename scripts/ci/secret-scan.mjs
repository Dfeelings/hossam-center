#!/usr/bin/env node
// Secret scan of every git-tracked file (project-local copy; same policy in every portfolio project).
//   node scripts/ci/secret-scan.mjs
// FAILS (exit 1) when a tracked file contains a provider credential format, a private key block, a server-secret
// assignment outside .env.example, or an env-file dump under another name - unless the exact file+rule is listed in
// security/secret-scan-allowlist.json  [{ "path": "...", "rule": "...", "reason": "...", "owner": "...", "expires": "YYYY-MM-DD" }]
// (max 180 days; expired/incomplete entries fail). Binary files are skipped. Values are never printed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";

export const RULES = {
  "google-api-key": /AIza[0-9A-Za-z_-]{35}/,
  "github-token": /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/,
  "aws-access-key": /\bAKIA[0-9A-Z]{16}\b/,
  // a real key body (>= 200 base64 chars); short documentation placeholders do not match
  "private-key": /-----BEGIN (RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----(?:\\n|\s)*[A-Za-z0-9+/=]{64}(?:(?:\\n|\s)*[A-Za-z0-9+/=]{16,}){2,}/,
  "slack-token": /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
  "stripe-live-key": /\b(sk|rk)_live_[A-Za-z0-9]{16,}/,
  "resend-key": /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/,
  "server-secret-assignment": /^\s*(export\s+)?[A-Z][A-Z0-9_]*(SECRET|TOKEN|PASSWORD|PRIVATE_KEY|API_KEY)\s*=\s*["']?(?!\$\{|<|your|change|replace|xxx|example|placeholder|\*\*\*)[^\s"'#]{12,}/m,
};
const ENV_LINE = /^[A-Z][A-Z0-9_]{2,}=\S+/gm;
// Source, docs and scripts hold variable assignments, not env dumps: the assignment/env-dump rules apply only to
// config-like files (no code extension, no shebang). Provider key formats are checked in every text file.
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs|md|mdx|yml|yaml|json|css|scss|html|svg|xml|txt|lock|sh|bash|py|rb|go|php|ps1|sql|example|sample)$/;

export function scan(files, read, today = new Date().toISOString().slice(0, 10), allowlist = []) {
  const allowed = new Set(allowlist.filter((e) => e.expires >= today).map((e) => `${e.path}|${e.rule}`));
  const findings = [];
  for (const f of files) {
    const body = read(f);
    if (body === null || body.includes("\0")) continue;
    const isExample = /(^|\/)\.env\.(example|sample)$/.test(f);
    const configLike = !CODE.test(f) && !body.startsWith("#!");
    for (const [rule, re] of Object.entries(RULES)) {
      if (rule === "server-secret-assignment" && (isExample || !configLike)) continue;
      if (re.test(body) && !allowed.has(`${f}|${rule}`)) findings.push({ file: f, rule });
    }
    if (!isExample && configLike && (body.match(ENV_LINE) ?? []).length >= 3 && !allowed.has(`${f}|env-dump`)) findings.push({ file: f, rule: "env-dump" });
  }
  return findings;
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname);
if (isMain) {
  const today = new Date().toISOString().slice(0, 10);
  let allowlist = [];
  const af = "security/secret-scan-allowlist.json"; // relative to the app directory (where CI runs it)
  if (fs.existsSync(af)) {
    try { allowlist = JSON.parse(fs.readFileSync(af, "utf8")); } catch { console.error(`::error::${af} is not JSON`); process.exit(2); }
    const max = new Date(Date.parse(today) + 180 * 864e5).toISOString().slice(0, 10);
    for (const e of allowlist) {
      if (!e?.path || !e.rule || !e.reason || !e.owner || !/^\d{4}-\d{2}-\d{2}$/.test(e.expires ?? "") || e.expires > max) { console.error(`::error::${af}: invalid entry ${JSON.stringify(e)}`); process.exit(2); }
      if (e.expires < today) { console.error(`::error::${af}: expired entry ${e.path} (${e.rule})`); process.exit(1); }
    }
  }
  // Whole repository, even when run from an app subdirectory; paths (and allowlist paths) are repo-root-relative.
  const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const files = execFileSync("git", ["-C", top, "ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
  const read = (f) => { try { return fs.readFileSync(`${top}/${f}`, "latin1"); } catch { return null; } };
  const findings = scan(files, read, today, allowlist);
  for (const x of findings) console.error(`::error file=${x.file}::SECRET_SCAN ${x.rule} (value not printed)`);
  if (findings.length) process.exit(1);
  console.log(`SECRET_SCAN_OK (${files.length} tracked files)`);
}

// node --test scripts/ci/secret-scan.check.mjs  - fixtures proving scripts/ci/secret-scan.mjs catches what it must
// (secret-shaped values are assembled at runtime so this file itself never contains one).
import { test } from "node:test";
import assert from "node:assert/strict";
import { scan } from "./secret-scan.mjs";

const run = (files, allow = []) => scan(Object.keys(files), (f) => files[f], "2026-12-02", allow).map((x) => `${x.file}:${x.rule}`);
const gkey = "AIza" + "Q".repeat(35);
const pkBody = Array.from({ length: 6 }, () => "M".repeat(64)).join("\n");
// PEM markers assembled at runtime so no secret scanner (this one or a project's own) sees a literal marker here.
const BEGIN = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
const END = ["-----END", "PRIVATE", "KEY-----"].join(" ");

test("a Google API key in any text file fails, even under a misleading name", () => assert.deepEqual(run({ "apple-icon.png": `GOOGLE_PLACES_API_KEY=${gkey}\n` }), ["apple-icon.png:google-api-key", "apple-icon.png:server-secret-assignment"]));
test("provider token formats fail", () => {
  assert.deepEqual(run({ "a.ts": `const t = "ghp_${"a".repeat(36)}"` }), ["a.ts:github-token"]);
  assert.deepEqual(run({ "b.md": `key AKIA${"B".repeat(16)}` }), ["b.md:aws-access-key"]);
});
test("a real-length private key fails; a short documentation placeholder passes", () => {
  assert.deepEqual(run({ "k.pem": `${BEGIN}\n${pkBody}\n${END}\n` }), ["k.pem:private-key"]);
  assert.deepEqual(run({ "docs/x.md": `"private_key": "${BEGIN}\\n...\\n${END}\\n"` }), []);
});
test("an env dump under another name fails; .env.example and shell scripts pass", () => {
  assert.deepEqual(run({ "env.download": "A_ONE=1\nB_TWO=2\nC_THREE=3\n" }), ["env.download:env-dump"]);
  assert.deepEqual(run({ ".env.example": "SECRET_TOKEN=change-me-please\nA=1\nB=2\nC=3\n" }), []);
  assert.deepEqual(run({ "deploy.sh": "#!/bin/bash\nAPP_DIR=/x\nPORT=1\nUSER_NAME=y\nAPI_TOKEN=abcdefghijklmnop\n" }), []);
});
test("placeholders are not secrets", () => assert.deepEqual(run({ "conf.env": "API_TOKEN=${API_TOKEN}\n" }), []));
test("binary files are skipped", () => assert.deepEqual(run({ "logo.png": `\0PNG ${gkey}` }), []));
test("an unexpired allowlist entry suppresses exactly that file and rule", () => {
  const files = { "ops/site.env": "A_ONE=1\nB_TWO=2\nC_THREE=3\n" };
  assert.deepEqual(run(files, [{ path: "ops/site.env", rule: "env-dump", reason: "r", owner: "o", expires: "2027-01-01" }]), []);
  assert.deepEqual(run(files, [{ path: "ops/site.env", rule: "env-dump", reason: "r", owner: "o", expires: "2026-01-01" }]), ["ops/site.env:env-dump"]);
});

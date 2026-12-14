import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const installer = new URL("../../scripts/install.sh", import.meta.url);

test("Linux join executes only the reviewed binary and pairs before installing", (t) => {
  const temp = mkdtempSync(join(tmpdir(), "matrix-node-installer-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const bin = join(temp, "fixture");
  const calls = join(temp, "calls");
  const binary = `#!/bin/sh
printf '%s\n' "$1" >> "$NODE_CALLS"
case "$1" in
  --version) echo 'matrix-node 0.1.0 (x86_64-unknown-linux-musl)' ;;
  device-policy) echo '{"state":"none"}' ;;
  pair) [ "${"$"}{PAIR_RET:-0}" = 0 ] || exit 17 ;;
esac
`;
  writeFileSync(bin, binary);
  writeFileSync(join(temp, "uname"), '#!/bin/sh\ncase "$1" in -s) echo Linux;; -m) echo x86_64;; esac\n', { mode: 0o700 });
  writeFileSync(join(temp, "id"), '#!/bin/sh\necho 1000\n', { mode: 0o700 });
  const sha = createHash("sha256").update(binary).digest("hex");
  const asset = "matrix-node-0.1.0-x86_64-unknown-linux-musl";
  writeFileSync(join(temp, "curl"), `#!/bin/sh
while [ "$#" -gt 2 ]; do shift; done
case "$2" in
  */${asset}) cp "$NODE_FIXTURE" "$1" ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  const env = { PATH: `${temp}:${process.env.PATH}`, HOME: temp, NODE_CALLS: calls, NODE_FIXTURE: bin };
  const args = [installer.pathname, "--join", "--pair", "K7M4-P9Q2"];
  const run = (extra, rest = []) => spawnSync("sh", [...args, ...rest], { env: { ...env, ...extra }, encoding: "utf8" });
  assert.equal(run({}, ["--dry-run"]).status, 0);
  assert.notEqual(run({}).status, 0);
  assert.notEqual(run({ MATRIX_NODE_SHA256: "0".repeat(64) }).status, 0);
  assert.equal(existsSync(calls), false);
  assert.notEqual(run({ MATRIX_NODE_SHA256: sha, PAIR_RET: "17" }).status, 0);
  assert.equal(readFileSync(calls, "utf8"), "--version\nself-check\ndevice-policy\npair\n");
  rmSync(calls);
  execFileSync("sh", args, { env: { ...env, MATRIX_NODE_SHA256: sha } });
  assert.equal(readFileSync(calls, "utf8"), "--version\nself-check\ndevice-policy\npair\ninstall\n");
});

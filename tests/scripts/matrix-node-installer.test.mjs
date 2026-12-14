import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const installer = new URL("../../scripts/install.sh", import.meta.url);

test("Linux join verifies the binary and resumes service installation with the same pairing", (t) => {
  const temp = mkdtempSync(join(tmpdir(), "matrix-node-installer-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const bin = join(temp, "fixture");
  const calls = join(temp, "calls");
  const pairing = join(temp, "pairing");
  const savedPairing = '{"paired":true,"nodeId":"4a93849b-0c1a-4a82-b433-769bbd81ca59","ownerId":"user_alice","platformUrl":"https://app.matrix-os.com","revoked":false}';
  const binary = `#!/bin/sh
printf '%s\n' "$1" >> "$NODE_CALLS"
case "$1" in
  --version) echo 'matrix-node 0.1.0 (x86_64-unknown-linux-musl)' ;;
  device-policy) echo '{"state":"none"}' ;;
  pair)
    [ "${"$"}{PAIR_RET:-0}" = 0 ] && [ ! -e "$NODE_PAIRING" ] || exit 17
    printf '%s' '${savedPairing}' > "$NODE_PAIRING" ;;
  status)
    if [ -f "$NODE_PAIRING" ]; then cat "$NODE_PAIRING"; else echo '{"paired":false}'; fi ;;
  install) [ "${"$"}{INSTALL_RET:-0}" = 0 ] || exit 18 ;;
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
  const env = { PATH: `${temp}:${process.env.PATH}`, HOME: temp, NODE_CALLS: calls, NODE_FIXTURE: bin, NODE_PAIRING: pairing };
  const pair = ["--pair", "K7M4-P9Q2"];
  const run = (extra, rest = pair) => spawnSync("sh", [installer.pathname, "--join", ...rest], { env: { ...env, ...extra }, encoding: "utf8" });
  assert.equal(run({}, [...pair, "--dry-run"]).status, 0);
  assert.notEqual(run({}).status, 0);
  assert.notEqual(run({ MATRIX_NODE_SHA256: "0".repeat(64) }).status, 0);
  assert.equal(existsSync(calls), false);
  assert.notEqual(run({ MATRIX_NODE_SHA256: sha, PAIR_RET: "17" }).status, 0);
  assert.equal(readFileSync(calls, "utf8"), "--version\nself-check\ndevice-policy\npair\n");
  rmSync(calls);
  const retry = ["--resume"];
  assert.notEqual(run({ MATRIX_NODE_SHA256: sha }, [...pair, ...retry]).status, 0);
  assert.notEqual(run({ MATRIX_NODE_SHA256: sha }, retry).status, 0);
  assert.equal(existsSync(pairing), false);
  rmSync(calls, { force: true });

  const failure = run({ MATRIX_NODE_SHA256: sha, INSTALL_RET: "18" });
  assert.equal(failure.status, 18);
  assert.match(failure.stderr, /--join --resume/);
  assert.equal(readFileSync(calls, "utf8"), "--version\nself-check\ndevice-policy\npair\ninstall\n");
  assert.equal(readFileSync(pairing, "utf8"), savedPairing);
  rmSync(calls);
  assert.notEqual(run({ MATRIX_NODE_SHA256: "0".repeat(64) }, retry).status, 0);
  assert.equal(existsSync(calls), false);

  const resumed = run({ MATRIX_NODE_SHA256: sha }, retry);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(readFileSync(calls, "utf8"), "--version\nself-check\ndevice-policy\nstatus\ninstall\n");
  assert.equal(readFileSync(pairing, "utf8"), savedPairing);

  rmSync(calls);
  writeFileSync(pairing, savedPairing.replace('"revoked":false', '"revoked":true'));
  assert.notEqual(run({ MATRIX_NODE_SHA256: sha }, retry).status, 0);
  assert.equal(readFileSync(calls, "utf8"), "--version\nself-check\ndevice-policy\nstatus\n");
});

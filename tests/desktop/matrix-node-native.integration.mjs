import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fixture } from "./matrix-node-runtime-fixture.mjs";

const execute = promisify(execFile);

test("Desktop rejects a running Rust node with an unavailable binding socket", async (t) => {
  const binary = process.env.MATRIX_NODE_TEST_BINARY;
  assert.ok(binary && isAbsolute(binary), "Set MATRIX_NODE_TEST_BINARY to the built matrix-node executable");
  const origin = "http://127.0.0.1:1";
  const app = await fixture(t, origin);
  const profile = app.profile("long-desktop-profile-".repeat(4));
  const config = join(profile, "matrix-node", "config");
  const state = join(profile, "matrix-node", "state");
  const nodeId = "dc586819-930f-42ca-93fb-b6ef3a838e8e";
  const ownerId = "user_fixture";
  const receipt = join(profile, "matrix-node-versions", "active");
  await mkdir(config, { recursive: true, mode: 0o700 });
  await mkdir(state, { mode: 0o700 });
  await writeFile(join(config, "node.json"), JSON.stringify({
    nodeId, ownerId, platformUrl: origin, displayName: "Desktop fixture",
    revision: 1, pairedAt: "2026-12-14T00:00:00Z",
  }), { mode: 0o600 });
  await writeFile(join(config, "identity.key"), Buffer.alloc(32, 1).toString("base64url"), { mode: 0o600 });

  // An existing regular file at the long profile's short socket directory
  // prevents the daemon from opening its socket without disturbing the run lock.
  const digest = createHash("sha256").update(config).digest("hex").slice(0, 32);
  const blocked = `/tmp/matrix-node-${process.geteuid()}-${digest}`;
  await writeFile(blocked, "occupied", { flag: "wx" });
  t.after(() => rm(blocked, { force: true }));

  // Stage a launcher for the unstripped debug binary. Isolate its device
  // policy and capture the logs that show the daemon started after bind failed.
  const quote = (path) => "'" + path.replaceAll("'", "'\"'\"'") + "'";
  await app.bundle(`#!/bin/sh
export MATRIX_NODE_DEVICE_POLICY_FILE="$MATRIX_NODE_CONFIG_DIR/device-policy.json"
if [ "$1" = run ]; then exec 2>"$MATRIX_NODE_STATE_DIR/run.log"; fi
exec ${quote(binary)} "$@"
`);
  const controller = app.open(profile, ownerId);
  const result = await controller.resume();
  const log = await readFile(join(state, "run.log"), "utf8");
  assert.match(log, /"event":"computer_socket_unavailable"/);
  assert.match(log, /"event":"node_started"/);
  assert.deepEqual(result, { status: "unavailable" });
  await assert.rejects(readFile(receipt), { code: "ENOENT" });
  const { stdout } = await execute(binary, ["status", "--json"], {
    env: {
      HOME: profile, MATRIX_PLATFORM_URL: origin,
      MATRIX_NODE_CONFIG_DIR: config, MATRIX_NODE_STATE_DIR: state,
    },
    timeout: 5000,
  });
  assert.equal(JSON.parse(stdout).running, false);

  await rm(blocked);
  assert.deepEqual(await controller.resume(), { status: "linked", nodeId });
  assert.match(await readFile(receipt, "utf8"), /"active"/);
});

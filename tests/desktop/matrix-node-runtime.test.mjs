import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fixture, origin } from "./matrix-node-runtime-fixture.mjs";

const stableId = "dc586819-930f-42ca-93fb-b6ef3a838e8e";
const canaryId = "fc586819-930f-42ca-93fb-b6ef3a838e8e";

const working = `#!${process.execPath}
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const config = process.env.MATRIX_NODE_CONFIG_DIR;
const state = process.env.MATRIX_NODE_STATE_DIR;
const running = path.join(config, "run.lock");
const status = JSON.parse(fs.readFileSync(path.join(config, "pairing.json"), "utf8"));
if (process.argv[2] === "status") {
  status.running = fs.existsSync(running);
  if (status.running && status.failWhenRunning) process.exit(1);
  if (status.running && status.liveNodeId) status.nodeId = status.liveNodeId;
  console.log(JSON.stringify(status));
} else if (process.argv[2] === "run") {
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(running, String(process.pid), { flag: "wx" });
  fs.writeFileSync(path.join(state, "bin-directory"), process.env.MATRIX_NODE_BIN_DIR);
  const bindingId = status.nodeId;
  const socketPath = path.join(config, "computer.sock");
  const server = bindingId && net.createServer(socket => {
    socket.once("data", data => {
      if (data.toString() !== '{"v":1,"op":"status"}\\n') return socket.destroy();
      socket.end(JSON.stringify({ v: 1, ok: true, machineId: bindingId, ownerId: status.ownerId, state: "no_slot" }) + "\\n");
    });
  }).listen(socketPath, () => fs.chmodSync(socketPath, 0o600));
  process.on("SIGTERM", () => {
    fs.unlinkSync(running);
    if (server) server.close(() => process.exit(0));
    else process.exit(0);
  });
  setInterval(() => {}, 1000);
}
`;

async function pair(nodeData, ownerId, nodeId, extra = {}) {
  const config = join(nodeData, "config");
  await mkdir(config, { recursive: true, mode: 0o700 });
  await writeFile(join(config, "pairing.json"), JSON.stringify({
    paired: true, ownerId, nodeId, platformUrl: origin, revoked: false, ...extra,
  }));
}

test("a failed candidate status probe falls back to the prior verified node", async (t) => {
  const app = await fixture(t);
  const profile = app.profile("stable");
  await pair(join(profile, "matrix-node"), "alice", stableId);
  await app.bundle(working);
  const original = app.open(profile, "alice");
  assert.deepEqual(await original.resume(), { status: "linked", nodeId: stableId });
  await original.stop();

  await app.bundle("#!/bin/sh\nexit 1\n");
  const upgraded = app.open(profile, "alice");
  assert.deepEqual(await upgraded.resume(), { status: "linked", nodeId: stableId });
});

test("a status fallback checks ownership and stops a node that fails verification after launch", async (t) => {
  const app = await fixture(t);
  const profile = app.profile("stable");
  const nodeData = join(profile, "matrix-node");
  await pair(nodeData, "alice", stableId);
  await app.bundle(working);
  const original = app.open(profile, "alice");
  assert.equal((await original.resume()).status, "linked");
  await original.stop();

  await app.bundle("#!/bin/sh\nexit 1\n");
  const upgraded = app.open(profile, "bob");
  assert.equal((await upgraded.resume()).status, "unavailable");
  await assert.rejects(readFile(join(nodeData, "config", "run.lock")), { code: "ENOENT" });

  for (const invalid of [{ liveNodeId: canaryId }, { failWhenRunning: true }]) {
    await pair(nodeData, "alice", stableId, invalid);
    const changed = app.open(profile, "alice");
    assert.equal((await changed.resume()).status, "unavailable");
    await assert.rejects(readFile(join(nodeData, "config", "run.lock")), { code: "ENOENT" });
  }
});

for (const [failure, liveStatus, expected, bindingId = "status.nodeId"] of [
  ["an unreadable live status", "process.exit(1);", "linked"],
  ["a mismatched live node ID", `status.nodeId = "${canaryId}";`, "linked"],
  ["a missing binding socket", "", "linked", "null"],
  ["a mismatched binding node ID", "", "linked", JSON.stringify(canaryId)],
  ["revocation", "status.revoked = true;", "unavailable"],
  ["a session change", 'fs.writeFileSync(path.join(state, "signed-out"), "1"); process.exit(1);', "unavailable"],
]) {
  test(`the runtime handles ${failure} after the candidate starts`, async (t) => {
    const app = await fixture(t);
    const profile = app.profile("stable");
    const nodeData = join(profile, "matrix-node");
    await pair(nodeData, "alice", stableId);
    await app.bundle(working);
    const original = app.open(profile, "alice");
    assert.deepEqual(await original.resume(), { status: "linked", nodeId: stableId });
    await original.stop();

    const candidate = working.replace("status.running = fs.existsSync(running);", `
      status.running = fs.existsSync(running);
      if (status.running) { ${liveStatus} }
    `).replace("const bindingId = status.nodeId;", `const bindingId = ${bindingId};`);
    await app.bundle(candidate);
    const upgraded = app.open(profile, "alice", () =>
      existsSync(join(nodeData, "state", "signed-out"))
        ? null
        : { owner: "alice", generation: 1, token: "fixture-token" },
    );
    const result = await upgraded.resume();
    assert.deepEqual(result, expected === "linked"
      ? { status: "linked", nodeId: stableId }
      : { status: "unavailable" });
    if (expected === "linked") {
      const active = JSON.parse(await readFile(join(profile, "matrix-node-versions", "active"), "utf8"));
      assert.deepEqual(active, { active: createHash("sha256").update(working).digest("hex") });
    } else {
      await assert.rejects(readFile(join(nodeData, "config", "run.lock")), { code: "ENOENT" });
    }
  });
}

test("Stable and Canary can run different pairings for the same OS user", async (t) => {
  const app = await fixture(t);
  const stable = app.profile("Matrix OS");
  const canary = app.profile("Matrix OS Canary");
  const stableData = join(stable, "matrix-node");
  const canaryData = join(canary, "matrix-node");
  await pair(app.shared, "alice", stableId);
  await pair(stableData, "alice", stableId);
  await pair(canaryData, "bob", canaryId);
  await app.bundle(working);
  const stableController = app.open(stable, "alice");
  const canaryController = app.open(canary, "bob");
  assert.deepEqual(await stableController.resume(), { status: "linked", nodeId: stableId });
  assert.deepEqual(await canaryController.resume(), { status: "linked", nodeId: canaryId });

  assert.equal(await readFile(join(stableData, "state", "bin-directory"), "utf8"), join(stableData, "bin"));
  assert.equal(await readFile(join(canaryData, "state", "bin-directory"), "utf8"), join(canaryData, "bin"));
  await assert.rejects(readFile(join(app.shared, "config", "run.lock")), { code: "ENOENT" });
  await canaryController.stop();
  await assert.rejects(readFile(join(canaryData, "config", "run.lock")), { code: "ENOENT" });
  assert.deepEqual(await stableController.resume(), { status: "linked", nodeId: stableId });
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const runtime = new URL("../../desktop/src/main/matrix-node/runtime.ts", import.meta.url);
// The Electron bundler accepts extensionless imports. Resolve them for the
// Node test runner so the tests can call the same runtime without bundling it.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return next(context.parentURL === runtime.href && specifier.startsWith("./") ? specifier + ".ts" : specifier, context);
  },
});
const { createDesktopMatrixNode } = await import(runtime.href);
hooks.deregister();

const origin = "https://app.matrix-os.com";
const stableId = "dc586819-930f-42ca-93fb-b6ef3a838e8e";
const canaryId = "fc586819-930f-42ca-93fb-b6ef3a838e8e";

const working = `#!${process.execPath}
const fs = require("node:fs");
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
  process.on("SIGTERM", () => { fs.unlinkSync(running); process.exit(0); });
  setInterval(() => {}, 1000);
}
`;

async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(), "matrix-node-runtime-"));
  const resources = join(temp, "resources");
  const resourceDir = join(resources, "matrix-node");
  const shared = join(temp, "Matrix Node");
  const controllers = [];
  t.after(async () => {
    await Promise.all(controllers.map(controller => controller.stop()));
    await rm(temp, { recursive: true, force: true });
  });
  await mkdir(resourceDir, { recursive: true });

  return {
    shared,
    profile(name) {
      return join(temp, name);
    },
    async bundle(binary) {
      await writeFile(join(resourceDir, "matrix-node"), binary);
      const cpu = process.arch === "arm64" ? "aarch64" : "x86_64";
      await writeFile(join(resourceDir, "matrix-node.json"), JSON.stringify({
        target: `${cpu}-unknown-linux-musl`,
        sha256: createHash("sha256").update(binary).digest("hex"),
        size: Buffer.byteLength(binary),
      }));
    },
    open(userData, owner, session = () => ({ owner, generation: 1, token: "fixture-token" })) {
      const controller = createDesktopMatrixNode({
        platform: "linux", resources, home: temp, origin, userData,
        session,
      });
      controllers.push(controller);
      return controller;
    },
  };
}

async function pair(nodeData, ownerId, nodeId, extra = {}) {
  const config = join(nodeData, "config");
  await mkdir(config, { recursive: true });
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

for (const [failure, liveStatus, expected] of [
  ["an unreadable live status", "process.exit(1);", "linked"],
  ["a mismatched live node ID", `status.nodeId = "${canaryId}";`, "linked"],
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
    `);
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

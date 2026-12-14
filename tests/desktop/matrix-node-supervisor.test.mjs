import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stageDesktopMatrixNode } from "../../desktop/src/main/matrix-node/artifacts.ts";
import { createMatrixNodeSupervisor } from "../../desktop/src/main/matrix-node/supervisor.ts";

test("one node survives duplicate starts, reaps on stop and falls back after a failed activation", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "matrix-node-supervision-"));
  const events = join(temp, "events");
  const good = join(temp, "good");
  const bad = join(temp, "bad");
  await writeFile(good, '#!/bin/sh\nprintf "%s\\n" "start:$MATRIX_NODE_SUPERVISED:$MATRIX_NODE_DESKTOP" >> "$NODE_EVENTS"\ntrap \'echo stopped >> "$NODE_EVENTS"; exit 0\' TERM\nwhile :; do sleep .05; done\n', { mode: 0o700 });
  await writeFile(bad, "#!/bin/sh\nexit 1\n", { mode: 0o700 });

  const controller = createMatrixNodeSupervisor({ NODE_EVENTS: events }, { startupMs: 200, shutdownMs: 500 });
  t.after(async () => { await controller.stop(); await rm(temp, { recursive: true, force: true }); });
  const activation = await Promise.all([controller.start(bad, good), controller.start(bad, good)]);
  assert.deepEqual(activation, [good, good]);
  await controller.stop();
  assert.equal(await readFile(events, "utf8"), `start:${process.pid}:1\nstopped\n`);
  assert.equal(await controller.start(good), good);
  await controller.stop();
  assert.equal(await readFile(events, "utf8"), `start:${process.pid}:1\nstopped\nstart:${process.pid}:1\nstopped\n`);
});

test("relaunch falls back to the verified binary from before a successful activation", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "matrix-node-rollback-"));
  const resources = join(temp, "resources");
  const resourceDir = join(resources, "matrix-node");
  const store = join(temp, "store");
  const failFlag = join(temp, "fail");
  const supervisor = () => createMatrixNodeSupervisor({ NODE_FAIL_FLAG: failFlag }, { startupMs: 200 });
  let controller = supervisor();
  t.after(async () => { await controller.stop(); await rm(temp, { recursive: true, force: true }); });
  const arch = process.arch;
  const target = `${arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-musl`;
  const stage = () => stageDesktopMatrixNode({ resources, store, platform: "linux", arch });
  async function packageBinary(binary) {
    await writeFile(join(resourceDir, "matrix-node"), binary);
    const sha256 = createHash("sha256").update(binary).digest("hex");
    await writeFile(join(resourceDir, "matrix-node.json"), JSON.stringify({ target, sha256, size: Buffer.byteLength(binary) }));
    return sha256;
  }
  async function activate(artifact) {
    const active = await controller.start(artifact.current, artifact.previous);
    assert.ok(active);
    await artifact.activated(active);
    await controller.stop();
    controller = supervisor();
    return active;
  }

  await mkdir(resourceDir, { recursive: true });
  const originalDigest = await packageBinary("#!/bin/sh\nexec sleep 60\n");
  const original = await stage();
  assert.equal(await activate(original), original.current);
  // A prior Desktop upgrade left a receipt containing just the active digest.
  await writeFile(join(store, "active"), originalDigest);
  await packageBinary('#!/bin/sh\n[ ! -e "$NODE_FAIL_FLAG" ] || exit 1\nexec sleep 60\n');
  const upgrade = await stage();
  assert.equal(await activate(upgrade), upgrade.current);
  assert.equal(await activate(await stage()), upgrade.current);

  await writeFile(failFlag, "");
  const relaunch = await stage();
  assert.equal(await activate(relaunch), original.current);
  assert.equal(await activate(await stage()), original.current);
});

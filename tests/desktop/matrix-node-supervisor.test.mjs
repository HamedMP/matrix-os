import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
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

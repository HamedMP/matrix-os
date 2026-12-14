import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = new URL("../../scripts/release/stage-matrix-node.mjs", import.meta.url);

test("emits a release checksum and stages only the requested source and target bytes", (t) => {
  const temp = mkdtempSync(join(tmpdir(), "matrix-node-artifacts-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const bin = join(temp, "node");
  const release = join(temp, "release");
  const packaged = join(temp, "packaged");
  const source = "a".repeat(40);
  const target = "x86_64-unknown-linux-musl";
  const version = "1.2.3";
  const name = `matrix-node-${version}-${target}`;
  const binary = Buffer.from("producer bytes");
  const hash = createHash("sha256").update(binary).digest("hex");
  writeFileSync(bin, binary);

  const run = (...args) => execFileSync(process.execPath, [script.pathname, ...args]);
  run("produce", bin, release, version, target, source);
  assert.equal(readFileSync(join(release, name + ".sha256"), "utf8"), `${hash}  ${name}\n`);
  run("bundle", release, packaged, target, source);
  assert.deepEqual(readFileSync(join(packaged, "matrix-node")), binary);

  const rejects = (...args) => assert.notEqual(spawnSync(process.execPath,
    [script.pathname, "bundle", release, packaged, ...args]).status, 0);
  rejects("aarch64-unknown-linux-musl", source);
  rejects(target, "b".repeat(40));
  writeFileSync(join(release, name), "corrupt");
  rejects(target, source);
  assert.deepEqual(readFileSync(join(packaged, "matrix-node")), binary);
});

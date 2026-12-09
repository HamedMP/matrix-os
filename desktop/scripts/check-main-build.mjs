import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

// Run after the canonical build. A successful bundler exit alone previously
// shipped a zero-byte declared entry and left Electron running without a window.
test("the declared Electron main build is nonempty", () => {
  const desktop = new URL("../", import.meta.url);
  const { main } = JSON.parse(readFileSync(new URL("package.json", desktop), "utf8"));
  const entry = new URL(main, desktop);
  const bytes = statSync(entry).size;
  assert.ok(bytes > 0, `${fileURLToPath(entry)} is only ${bytes} bytes`);
});

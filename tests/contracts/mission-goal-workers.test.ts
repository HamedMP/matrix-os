import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { it } from "vitest";

it("loads the public D70 contract in Node and verifies target replies against the admitted selector", () => {
  const fixture = fileURLToPath(new URL("./fixtures/mission-goal-workers.mjs", import.meta.url));
  execFileSync(process.execPath, [fixture], { timeout: 5000 });
});

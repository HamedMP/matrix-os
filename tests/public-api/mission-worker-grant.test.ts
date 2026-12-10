import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { it } from "vitest";

it("admits a target worker read only with the platform grant for that machine and selector", () => {
  execFileSync(process.execPath, [fileURLToPath(new URL("./fixtures/mission-worker-grant.mjs", import.meta.url))], { timeout: 5000 });
});

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { it } from "vitest";

it("sends a signed selector to the destination over the platform machine channel", () => {
  execFileSync("bun", [fileURLToPath(new URL("./fixtures/mission-worker-channel.mjs", import.meta.url))], { timeout: 5000 });
});

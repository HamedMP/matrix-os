import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { it } from "vitest";

it("binds the admitted caller and goal selector to the machine's broker request", () => {
  const fixture = fileURLToPath(new URL("./fixtures/mission-worker-source.mjs", import.meta.url));
  execFileSync("bun", ["--conditions=development", fixture], { timeout: 5000 });
});

it("counts the permitted workers across independent gateways through the platform broker", () => {
  const fixture = fileURLToPath(new URL("./fixtures/mission-worker-joined.mjs", import.meta.url));
  execFileSync("bun", ["--conditions=development", fixture], { timeout: 60000 });
}, 65000);

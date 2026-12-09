import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

it("loads the Agents contracts from the kernel under plain Node", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", `
    import { SpawnRequestSchema } from "@matrix-os/contracts/agents-orchestration";
    console.log(SpawnRequestSchema.safeParse({}).success);
  `], {
    cwd: resolve(import.meta.dirname, "../../../packages/kernel"),
    env: { PATH: process.env.PATH ?? "" },
    timeout: 30_000,
  });
  expect(stdout.trim()).toBe("false");
});

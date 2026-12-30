// The gateway loads @matrix-os/contracts as TypeScript source under native
// Node, without a bundler. Fault caught: an import that only resolves inside
// Vitest (such as "./limits.js" for a .ts file), which would crash the gateway
// at startup in production.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("blackboard contracts under native Node", () => {
  it("load through the package export without a bundler", () => {
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
      const contracts = await import('@matrix-os/contracts/blackboard');
      const view = { id: 'view_01JF9M4TAAAAAAAAAAAAAAAAAA', kind: 'panel', name: 'Native', sources: {}, root: { id: 'n_root', type: 'text' } };
      console.log(contracts.parseView(view).ok, contracts.evaluateExpression('a | count', { data: { a: [1, 2] } }));
    `], { cwd: resolve(import.meta.dirname, "../../../packages/gateway"), encoding: "utf8", timeout: 10_000 });
    expect(output.trim()).toBe("true 2");
  });
});

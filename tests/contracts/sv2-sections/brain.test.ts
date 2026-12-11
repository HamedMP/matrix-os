import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";

it("loads the Brain operation schemas through the full registry in plain Node", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", `
    import assert from "node:assert/strict";
    import { APP_OS_OPERATIONS, APP_OS_SCOPES } from "@matrix-os/contracts/app-os";
    import { PUBLIC_API_BINDINGS } from "@matrix-os/contracts/public-api";
    const list = "brain.entities.list";
    const dismiss = "brain.entities.dismiss";
    for (const name of [list, dismiss]) {
      assert.equal(APP_OS_OPERATIONS[name].target, "gateway");
      assert.equal(APP_OS_SCOPES[APP_OS_OPERATIONS[name].scope].humanOnly, true);
      assert.deepEqual(PUBLIC_API_BINDINGS[name].grantableTo, []);
    }
    assert.deepEqual(APP_OS_OPERATIONS[list].input.parse({status:"candidate"}), {status:"candidate"});
    assert.deepEqual(APP_OS_OPERATIONS[list].output.parse({state:"disabled"}), {state:"disabled"});
    assert.equal(APP_OS_OPERATIONS[dismiss].input.safeParse({id:"invalid",baseRevision:1}).success, false);
    console.log("Brain registry loaded");
  `], { cwd: process.cwd(), env: { ...process.env, NODE_OPTIONS: "" }, timeout: 5000 });
  expect(stdout.trim()).toBe("Brain registry loaded");
});

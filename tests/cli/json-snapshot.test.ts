import { describe, expect, it } from "vitest";
import { z } from "zod/v4";
import { APP_OS_OPERATIONS, type AppOsOperation } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS, type PublicApiBinding } from "@matrix-os/contracts/public-api";

/**
 * Spec 2773 C6: `--json` output of a `stable` operation never changes
 * incompatibly. The output JSON Schemas are pinned in a file snapshot;
 * an intended change updates the snapshot in the same reviewed PR.
 */
describe("stable operation output schemas", () => {
  it("match the pinned snapshot", async () => {
    const stable = (Object.entries(PUBLIC_API_BINDINGS) as [string, PublicApiBinding][])
      .filter(([, binding]) => binding.stability === "stable")
      .map(([name]) => name)
      .sort();
    expect(stable.length).toBeGreaterThan(0);
    const schemas = Object.fromEntries(stable.map((name) => {
      const operation = (APP_OS_OPERATIONS as Record<string, AppOsOperation>)[name]!;
      const shape = operation.kind === "call" ? operation.output : operation.event;
      return [name, z.toJSONSchema(shape, { io: "output", unrepresentable: "any" })];
    }));
    await expect(`${JSON.stringify(schemas, null, 2)}\n`).toMatchFileSnapshot("./__snapshots__/stable-output-schemas.json");
  });
});

import { describe, expect, it } from "vitest";
import { z } from "zod/v4";
import { APP_OS_OPERATIONS, type AppOsOperation } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS, type PublicApiBinding } from "@matrix-os/contracts/public-api";

/**
 * Spec 2773 C6: `--json` output of a `stable` operation never changes
 * incompatibly. Compare the published fields with their pinned schemas
 * after checking the explicitly supported extensions.
 */
type JsonSchema = z.core.JSONSchema.JSONSchema;

function stableSchema(name: string, schema: JsonSchema): JsonSchema {
  const optionalFields = name === "computers.get" ? ["hostedRegion", "shareBaseUrl"]
    : name === "computers.list" ? ["hostedRegion"] : [];
  if (optionalFields.length) {
    const computer = name === "computers.get" ? schema
      : (schema.properties?.items as JsonSchema).items as JsonSchema;
    for (const field of optionalFields) {
      expect(computer.required).not.toContain(field);
      delete computer.properties?.[field];
    }
  }
  if (name === "system.describe") {
    // The client materializes this extension as false when an older host omits it.
    // The mixed-version client regression verifies that decoder path.
    const flags = schema.properties?.flags as JsonSchema;
    const names = flags.propertyNames as JsonSchema;
    names.enum = names.enum?.filter((flag) => flag !== "team_chat_shares");
    flags.required = flags.required?.filter((flag) => flag !== "team_chat_shares");
  }
  return schema;
}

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
      return [name, stableSchema(name, z.toJSONSchema(shape, { io: "output", unrepresentable: "any" }))];
    }));
    await expect(`${JSON.stringify(schemas, null, 2)}\n`).toMatchFileSnapshot("./__snapshots__/stable-output-schemas.json");
  });
});

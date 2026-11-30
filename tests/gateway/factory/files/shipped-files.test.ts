import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseFactoryFile, parseRoleFile } from "../../../../packages/gateway/src/factory/files/parse.js";

const HOME = join(import.meta.dirname, "../../../../home/agents");

// Fault detected: a new owner's shipped template or roles fail validation, so the designer starts from a broken file.
describe("shipped factory files", () => {
  it("parse with the factory and role schemas and resolve each other", async () => {
    const engineer = parseRoleFile(await readFile(join(HOME, "roles/engineer.md"), "utf8"), { expectedId: "engineer" });
    const reviewer = parseRoleFile(await readFile(join(HOME, "roles/reviewer.md"), "utf8"), { expectedId: "reviewer" });
    expect(engineer.ok && reviewer.ok).toBe(true);
    if (!engineer.ok || !reviewer.ok) return;
    expect([engineer.value.output, reviewer.value.output]).toEqual(["commits", "findings"]);
    for (const role of [engineer.value, reviewer.value]) {
      expect(role.instructions).toContain("matrix-factory done");
      expect(role.instructions).toContain("matrix-factory reply");
      expect(role.instructions).toContain("not a project member");
    }
    const roles = new Map([["engineer", engineer.value], ["reviewer", reviewer.value]]);
    const template = parseFactoryFile(await readFile(join(HOME, "factories/_template.yaml"), "utf8"), { roles });
    expect(template).toMatchObject({ ok: true, value: { id: "matrix-os", triggers: [{ kind: "board" }, { kind: "linear" }] } });
  });
});

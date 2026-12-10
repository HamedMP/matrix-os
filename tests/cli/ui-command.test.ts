// Detects (composable UI, agent path): `matrix ui` writing without the current revision (lost
// updates), a value typed as text where JSON was meant ("true", "7"), an unknown surface or a
// non-object patch reaching the platform, and a stale write not retried on the fresh revision.
import { describe, expect, it, vi } from "vitest";
import { defaultUiConfig, applyUiConfigPatch, type UiConfig } from "../../packages/contracts/src/studio/ui-config.js";
import { parseUiValue, uiGet, uiPatch, uiSet, uiUndo } from "../../packages/sync-client/src/cli/commands/ui.js";

function fakeClient() {
  let config: UiConfig<"sidebar"> = defaultUiConfig("sidebar");
  const commit = (input: { baseRevision: number; patch: Record<string, unknown> }) => {
    const result = applyUiConfigPatch("sidebar", config, input);
    if (!result.ok) throw Object.assign(new Error(result.reason), { code: result.reason === "conflict" ? "conflict" : "invalid_request" });
    config = result.config;
    return config;
  };
  const client = {
    studio: {
      ui: {
        get: vi.fn(async () => structuredClone(config)),
        patch: vi.fn(async (input: { surface: string; baseRevision: number; patch: Record<string, unknown> }) => commit({ baseRevision: input.baseRevision, patch: input.patch })),
        undo: vi.fn(async (input: { baseRevision: number }) => commit({ baseRevision: input.baseRevision, patch: { groupBy: "space" } })),
        reset: vi.fn(async (input: { baseRevision: number }) => commit({ baseRevision: input.baseRevision, patch: {} })),
      },
    },
  };
  return { client, bump: (patch: Record<string, unknown>) => commit({ baseRevision: config.revision, patch }) };
}

describe("matrix ui", () => {
  it("parses values as JSON first, then as text", () => {
    expect(parseUiValue("true")).toBe(true);
    expect(parseUiValue("7")).toBe(7);
    expect(parseUiValue('["a","b"]')).toEqual(["a", "b"]);
    expect(parseUiValue("status")).toBe("status");
  });

  it("set and patch write against the current revision, retrying once after another writer", async () => {
    const f = fakeClient();
    expect(await uiSet(f.client, "sidebar", "groupBy", "status")).toMatchObject({ groupBy: "status", revision: 1 });
    // Another device commits between this command's read and write.
    const original = f.client.studio.ui.get.getMockImplementation()!;
    f.client.studio.ui.get.mockImplementationOnce(async () => { const stale = await original(); f.bump({ idleShelfDays: 9 }); return stale; });
    expect(await uiPatch(f.client, "sidebar", '{"thenBy":"none"}')).toMatchObject({ thenBy: "none", idleShelfDays: 9, revision: 3 });
    expect(await uiUndo(f.client, "sidebar")).toMatchObject({ revision: 4 });
    expect(await uiGet(f.client, "sidebar")).toMatchObject({ revision: 4 });
  });

  it("refuses an unknown surface or a non-object patch before calling the platform", async () => {
    const f = fakeClient();
    await expect(uiGet(f.client, "dock")).rejects.toMatchObject({ code: "invalid_request" });
    await expect(uiPatch(f.client, "sidebar", "[1,2]")).rejects.toMatchObject({ code: "invalid_request" });
    await expect(uiPatch(f.client, "sidebar", "{not json")).rejects.toMatchObject({ code: "invalid_request" });
    expect(f.client.studio.ui.patch).not.toHaveBeenCalled();
  });
});

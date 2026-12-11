// Detects (composable UI, agent path): `matrix ui` writing without the current revision (lost
// updates), a value typed as text where JSON was meant ("true", "7"), an unknown surface or a
// non-object patch reaching the platform, and a stale write not retried on the fresh revision.
import { runCommand } from "citty";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultUiConfig, applyUiConfigPatch, type UiConfig } from "../../packages/contracts/src/studio/ui-config.js";
import { defaultSidebarUiConfigV2 } from "../../packages/contracts/src/studio/ui-config-sidebar-v2.js";
import { createMatrixClient } from "../../packages/client/src/client.js";
import { cliApiClient } from "../../packages/sync-client/src/cli/api-client.js";
import { parseUiValue, uiCommand, uiGet, uiPatch, uiSet, uiUndo } from "../../packages/sync-client/src/cli/commands/ui.js";

vi.mock(import("../../packages/sync-client/src/cli/api-client.js"), async (importOriginal) => ({
  ...await importOriginal(),
  cliApiClient: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(cliApiClient).mockReset();
});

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

  it("prints a read-only diff at the fetched revision and applies that exact preview", async () => {
    const f = fakeClient();
    f.bump({ groupBy: "status" });
    vi.mocked(cliApiClient).mockResolvedValue(f.client as never);
    const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const patch = '{"thenBy":"none","decorations":{"badges":false}}';

    await runCommand(uiCommand, { rawArgs: ["diff", "sidebar", patch] });
    const diff = JSON.parse(output.mock.calls[0]![0]);
    const before = defaultUiConfig("sidebar").decorations;
    expect(diff).toEqual({
      surface: "sidebar",
      baseRevision: 1,
      changes: [{ key: "decorations", before, after: { ...before, badges: false } }],
    });
    expect(cliApiClient).toHaveBeenCalledWith(expect.anything(), { session: true });
    expect(f.client.studio.ui.get).toHaveBeenCalledExactlyOnceWith({ surface: "sidebar" });
    expect(f.client.studio.ui.patch).not.toHaveBeenCalled();

    await runCommand(uiCommand, { rawArgs: ["patch", "sidebar", "--base-revision", String(diff.baseRevision), patch] });
    expect(f.client.studio.ui.patch).toHaveBeenCalledExactlyOnceWith({
      surface: "sidebar", baseRevision: 1, patch: JSON.parse(patch),
    });
    expect(f.client.studio.ui.get).toHaveBeenCalledTimes(1);
    expect(JSON.parse(output.mock.calls[1]![0])).toMatchObject({ revision: 2, decorations: { badges: false } });
  });

  it.each([
    ["patch", ['{"groupBy":"computer"}']],
    ["undo", []],
    ["reset", []],
  ] as const)("reports a stale reviewed %s once without rebasing", async (verb, positional) => {
    const f = fakeClient();
    f.bump({ groupBy: "project" });
    vi.mocked(cliApiClient).mockResolvedValue(f.client as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const exit = process.exitCode;
    try {
      await runCommand(uiCommand, { rawArgs: [verb, "sidebar", ...positional, "--base-revision", "0"] });
      expect(f.client.studio.ui[verb]).toHaveBeenCalledTimes(1);
      expect(f.client.studio.ui[verb].mock.calls[0]?.[0]).toMatchObject({ surface: "sidebar", baseRevision: 0 });
      expect(f.client.studio.ui.get).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(expect.stringMatching(/conflict/i));
      expect(await uiGet(f.client, "sidebar")).toMatchObject({ revision: 1, groupBy: "project" });
    } finally {
      process.exitCode = exit;
    }
  });

  it("previews and applies an opted-in custom section and style through the typed client", async () => {
    const config = { ...defaultSidebarUiConfigV2(), revision: 14 };
    const section = { kind: "custom", id: "deploys", title: "Deploys", filter: { titleContains: "deploy" } } as const;
    const patch = { sections: [section, ...config.sections], density: "compact", style: { spaceMark: "star" } };
    const committed = { ...config, ...patch, revision: 15 };
    const call = vi.fn().mockResolvedValueOnce(config).mockResolvedValueOnce(committed);
    const client = createMatrixClient({ platformUrl: "https://matrix.test", auth: { kind: "cookie" }, platformTransport: { call } });
    vi.mocked(cliApiClient).mockResolvedValue(client);
    const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const args = ["sidebar", "--sidebar-config-version", "2", JSON.stringify(patch)];

    await runCommand(uiCommand, { rawArgs: ["diff", ...args] });
    expect(JSON.parse(output.mock.calls[0]![0])).toEqual({
      surface: "sidebar",
      baseRevision: 14,
      changes: [
        { key: "density", before: "comfortable", after: "compact" },
        { key: "sections", before: config.sections, after: patch.sections },
        { key: "style", before: config.style, after: patch.style },
      ],
    });
    expect(call.mock.calls).toEqual([["studio.ui.get", { surface: "sidebar", sidebarConfigVersion: 2 }, undefined]]);

    await runCommand(uiCommand, { rawArgs: ["patch", ...args, "--base-revision", "14"] });
    expect(call.mock.calls[1]).toEqual(["studio.ui.patch", { surface: "sidebar", sidebarConfigVersion: 2, baseRevision: 14, patch }, undefined]);
    expect(JSON.parse(output.mock.calls[1]![0])).toEqual(committed);
  });
});

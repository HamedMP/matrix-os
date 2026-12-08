import { afterEach, describe, expect, it, vi } from "vitest";

const preview = {
  previewId: `vip_${"a".repeat(24)}`, expiresAt: "2026-12-08T07:00:00.000Z", app: "agents-first", title: "Agents first", publisher: "nima-dev",
  version: "1.0.0", sha: "0".repeat(40), digest: "f".repeat(64), views: [{ id: "view:agents-first.main", title: "Agents first" }],
  permissions: [{ scope: "terminal.list", title: "See terminal names and status", risky: false }, { scope: "terminal.control", title: "Type into terminals", risky: true }],
};
const client = {
  views: { install: { preview: vi.fn(async () => preview), commit: vi.fn(async (input: { scopes: string[] }) => ({ app: "agents-first", views: ["view:agents-first.main"], sha: preview.sha, scopes: input.scopes })) } },
};
vi.mock(import("../../../packages/sync-client/src/cli/api-client.js"), async (importOriginal) => ({
  ...await importOriginal(), cliApiClient: async () => client,
}));

const { viewsCommand } = await import("../../../packages/sync-client/src/cli/commands/views.js");
const install = (viewsCommand.subCommands as Record<string, { run: (ctx: unknown) => Promise<void> }>).install!;
const run = (args: Record<string, unknown>) => install.run({ args: { git: "https://github.com/acme/agents-first", json: false, yes: false, "all-scopes": false, ...args } });

afterEach(() => { vi.restoreAllMocks(); client.views.install.commit.mockClear(); client.views.install.preview.mockClear(); });

describe("matrix views install", () => {
  // Fault: the CLI installs, or grants permissions, without being told to.
  it("only previews without --yes", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await run({});
    expect(client.views.install.commit).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join("\n")).toContain("Not installed");
    expect(log.mock.calls.flat().join("\n")).toContain("terminal.control");
  });

  it("grants no scope unless named, and all with --all-scopes", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await run({ yes: true });
    expect(client.views.install.commit).toHaveBeenLastCalledWith({ previewId: preview.previewId, scopes: [] });
    await run({ yes: true, scopes: "terminal.list" });
    expect(client.views.install.commit).toHaveBeenLastCalledWith({ previewId: preview.previewId, scopes: ["terminal.list"] });
    await run({ yes: true, "all-scopes": true });
    expect(client.views.install.commit).toHaveBeenLastCalledWith({ previewId: preview.previewId, scopes: ["terminal.list", "terminal.control"] });
  });
});

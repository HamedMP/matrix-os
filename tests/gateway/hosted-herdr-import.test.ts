import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import type { HostedHerdrImportSession } from "@matrix-os/contracts/herdr-terminals";
import { describe, expect, it, vi } from "vitest";
import { createHostedHerdrImportReader, hostedHerdrImportFromEnv } from "../../packages/gateway/src/herdr/hosted-import.js";
import { registerHerdrSessionRoutes } from "../../packages/gateway/src/herdr/register.js";
import { createTerminalLiveOwnership } from "../../packages/gateway/src/terminal-live-ownership.js";

const OWNER = "user_herdr_host";

function gateway(read?: () => Promise<HostedHerdrImportSession[]>) {
  const app = new Hono();
  registerHerdrSessionRoutes({
    app,
    upgradeWebSocket: (() => () => new Response(null)) as UpgradeWebSocket,
    adapter: null,
    getPrincipal: (c: Context) => ({ source: "jwt", userId: c.req.header("x-actor") ?? "" }),
    terminalOwnerIds: [OWNER],
    terminalLiveOwnership: createTerminalLiveOwnership(),
    hostedImport: read,
  });
  return app;
}

describe("hosted Herdr adoption inventory route", () => {
  it("publishes candidates only on the exact owner runtime", async () => {
    const sessions: HostedHerdrImportSession[] = [{ session: "work", status: "ready", terminals: [{
      address: "t1j0", createdAtMs: 1712345678900,
      space: { id: "workspace_ops", name: "Operations" }, tab: { id: "tab_ci", name: "CI" },
    }] }];
    const read = vi.fn(async () => sessions);
    const app = gateway(read);
    const outsider = await app.request("/api/terminal/herdr-import", { headers: { "x-actor": "other" } });
    expect(outsider.status).toBe(404);
    expect(read).not.toHaveBeenCalled();
    const owner = await app.request("/api/terminal/herdr-import", { headers: { "x-actor": OWNER } });
    expect(owner.status).toBe(200);
    expect(await owner.json()).toEqual({ sessions });
    expect(read).toHaveBeenCalledOnce();
    const legacy = await app.request("/api/terminal/herdr", { headers: { "x-actor": OWNER } });
    expect(await legacy.json()).toEqual({ available: false, status: "unavailable", sessions: [] });
    expect((await app.request("/api/terminal/herdr-import/adopt", { method: "POST", headers: { "x-actor": OWNER } })).status).toBe(404);
  });

  it("does not offer inventory when the host source is absent", async () => {
    const response = await gateway().request("/api/terminal/herdr-import", { headers: { "x-actor": OWNER } });
    expect(response.status).toBe(404);
  });

  it("keeps exact literal births within each approved core and omits relay or uncertain rows", async () => {
    const open = vi.fn(async (session: string) => {
      const call = vi.fn(async (method: string) => {
        if (method === "server.status") return { core: { id: session === "work" ? "01234567" : "abcdef01" } };
        expect(method).toBe("terminal.list");
        const valid = { address: "t1j0", created_ms: 1712345678900, state: "live", title: "An OSC title",
          labels: { "herdr.space": "workspace_ops", "herdr.tab": "tab_ci", where: "Operations / CI" },
          foreground: { name: "codex", argv: ["private argument"], cwd: "/private" } };
        return { terminals: [valid,
          { ...valid, address: "ci/t1j0" }, { ...valid, address: "t3m4", created_ms: 0 },
          { ...valid, address: "t15j", state: "finished" },
          { ...valid, address: "t1j2", labels: { ...valid.labels, where: "ambiguous / nested / label" }, foreground: null },
        ] };
      });
      return { call, close: vi.fn() };
    });
    const read = createHostedHerdrImportReader({ sessions: ["work", "other", "../foreign", "matrix-managed"], open });
    const app = gateway(read);
    const response = await app.request("/api/terminal/herdr-import", { headers: { "x-actor": OWNER } });
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload).toEqual({ sessions: ["work", "other"].map((session) => ({ session, status: "ready", terminals: [{
      address: "t1j0", createdAtMs: 1712345678900,
      space: { id: "workspace_ops", name: "Operations" }, tab: { id: "tab_ci", name: "CI" }, foreground: { name: "codex" },
    }, {
      address: "t1j2", createdAtMs: 1712345678900,
      space: { id: "workspace_ops", name: null }, tab: { id: "tab_ci", name: null },
    }] })) });
    expect(open.mock.calls).toEqual([["work"], ["other"]]);
    for (const result of open.mock.results) expect((await result.value).close).toHaveBeenCalledOnce();
  });

  it("keeps discovery unavailable without an explicit configured source", () => {
    expect(hostedHerdrImportFromEnv({ XDG_RUNTIME_DIR: "/private/runtime", MATRIX_HERDR_IMPORT_SESSIONS: "work" })).toBeUndefined();
    expect(hostedHerdrImportFromEnv({ XDG_RUNTIME_DIR: "/private/runtime", MATRIX_HERDR_IMPORT: "1" })).toBeUndefined();
  });

  it("refuses symlinked and regular files at approved socket locations", async () => {
    const root = await mkdtemp(join(tmpdir(), "hosted-herdr-import-"));
    try {
      await mkdir(join(root, "herdr-core"), { mode: 0o700 });
      const regular = join(root, "herdr-core", "regular.sock");
      await writeFile(regular, "fixture", { mode: 0o600 });
      await symlink(regular, join(root, "herdr-core", "link.sock"));
      const read = hostedHerdrImportFromEnv({
        XDG_RUNTIME_DIR: root, MATRIX_HERDR_IMPORT: "1", MATRIX_HERDR_IMPORT_SESSIONS: "regular,link",
      });
      expect(await read?.()).toEqual(["regular", "link"].map((session) => ({ session, status: "unavailable", terminals: [] })));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

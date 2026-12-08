import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMatrixClient } from "@matrix-os/client";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { createTerminalEventHub } from "../../packages/gateway/src/terminal-agent/events";

const workspaceId = `tws_${"a".repeat(32)}`;
const tabId = `tt_${"b".repeat(32)}`;
const otherId = `tt_${"c".repeat(32)}`;
const ref = { workspaceId, tabId };
const tab = (id: string, name: string) => ({
  id, name, cwd: "/home/matrix/private", status: "running" as const, accessScope: "owner" as const,
  updatedAt: "2026-12-01T10:00:00Z",
});
const path = "/api/v1/stream/terminal.events";

afterEach(unbindPublicApi);

describe("production terminal.events SSE source", () => {
  it("streams owner tab lifecycle metadata and resumes with the same filters", async () => {
    const workspace = { id: workspaceId, scope: "main" as const, tabs: [] as ReturnType<typeof tab>[] };
    const runtime = { listWorkspaces: async () => [workspace] };
    const reported = vi.fn(async () => new Map());
    const hub = createTerminalEventHub({ runtime: runtime as never, status: { list: reported }, autoStart: false });
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
    const api = registerPublicApi(app, {
      env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" }, terminal: runtime as never,
      terminalOwnerIds: ["default"], terminalEvents: hub,
    });

    try {
      // The public route is wired through registerPublicApi, with a real hub reading the runtime.
      const initial = await app.request(path);
      expect(initial.status).toBe(200);
      const fetcher: typeof fetch = vi.fn((url, init) => app.request(String(url), init));
      const client = createMatrixClient({ platformUrl: "", gatewayUrl: "http://localhost", auth: { kind: "session" }, fetch: fetcher });
      const seen = vi.fn();
      const resync = vi.fn(async () => undefined);
      const sub = client.subscribe("terminal.events", { workspaceId, tabId, onEvent: seen, resync });
      try {
        await vi.waitFor(() => expect(fetcher).toHaveBeenCalledWith(
          expect.stringContaining(`workspaceId=${workspaceId}&tabId=${tabId}`), expect.anything(),
        ));
        await hub.tick();
        workspace.tabs = [tab(otherId, "Other"), tab(tabId, "Shell")];
        await hub.tick();
        await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(1));
        expect(seen.mock.calls[0]![0]).toMatchObject({ kind: "created", ref, tab: { name: "Shell" } });
        expect(JSON.stringify(seen.mock.calls)).not.toContain("/home/matrix");
        const after = sub.cursor()!;
        sub.close();
        workspace.tabs = [tab(otherId, "Also renamed"), tab(tabId, "Renamed")];
        await hub.tick();
        reported.mockResolvedValue(new Map([[`${workspaceId}:${tabId}`, {
          status: "working", message: "private agent message", reportedAt: "2026-12-01T10:00:01Z",
        }]]));
        await hub.tick();
        workspace.tabs = [tab(otherId, "Also renamed")];
        await hub.tick();

        const replay = client.subscribe("terminal.events", { after, workspaceId, tabId, onEvent: seen, resync });
        try {
          await vi.waitFor(() => expect(seen.mock.calls.map(([event]) => event.kind)).toEqual(["created", "title", "status", "removed"]));
          expect(resync).not.toHaveBeenCalled();
          expect(JSON.stringify(seen.mock.calls)).not.toContain("private agent message");
        } finally {
          replay.close();
        }
      } finally {
        sub.close();
        client.dispose();
        await initial.body!.cancel();
      }
    } finally {
      await api.close();
      hub.shutdown();
    }
  });

  it("rejects malformed, unknown, and repeated terminal filters before opening a stream", async () => {
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
    const api = registerPublicApi(app, {
      env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" },
      terminal: null, terminalOwnerIds: [],
    });
    try {
      for (const query of ["tabId=../../other", "unknown=any", `tabId=${tabId}&tabId=${tabId}`]) {
        expect((await app.request(`${path}?${query}`)).status).toBe(400);
      }
      for (const operation of ["terminal.tab.attach", "views.unknown"]) {
        const unsupported = await app.request(`/api/v1/stream/${operation}`);
        expect(unsupported.status).toBe(404);
        expect(await unsupported.json()).toMatchObject({ error: { code: "not_found" } });
      }
    } finally {
      await api.close();
    }
  });
});

import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import type { TerminalRef, TerminalTab, TerminalWorkspace } from "@matrix-os/contracts";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { registerShellTerminalRoutes } from "../../packages/gateway/src/server/shell-terminal-routes.js";
import { createTerminalTabCredentials } from "../../packages/gateway/src/terminal-agent/tab-credential.js";

const owner = "spawn-fixture";
const ownerToken = "spawn-fixture-owner";
const workspaceId = `tws_${"1".repeat(32)}`;
const parent: TerminalRef = { workspaceId, tabId: `tt_${"2".repeat(32)}` };
const child: TerminalRef = { workspaceId, tabId: `tt_${"3".repeat(32)}` };

it("admits a verified pane only as its own parent through the mounted spawn route", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "mx-spawn-mount-"));
  vi.stubEnv("MATRIX_FLAGS", "studio_v2,studio_v2_terminals");
  vi.stubEnv("MATRIX_USER_ID", owner);
  vi.stubEnv("MATRIX_AUTH_TOKEN", ownerToken);
  const credentials = createTerminalTabCredentials();
  try {
    let current = true;
    const tab = {
      id: parent.tabId, workspaceId, accessScope: "owner", status: "running",
      incarnation: `ti_${"4".repeat(32)}`,
    } as TerminalTab;
    let paneToken = "";
    await credentials.launch(async ({ env }) => {
      paneToken = env.MATRIX_TERMINAL_TOKEN;
      return { tab, lifetime: { signal: new AbortController().signal, isCurrent: async () => current } };
    });
    const run = vi.fn(async () => ({ ref: child, tab: { ...tab, id: child.tabId }, parent }));
    const runtime = {
      listWorkspaces: async () => [{ id: workspaceId, scope: "main", tabs: [tab] } as TerminalWorkspace],
      terminateTab: vi.fn(),
    };
    const app = new Hono();
    app.use("*", authMiddleware(ownerToken, { verifyTerminalTabToken: credentials.verifyBinding }));
    registerShellTerminalRoutes({
      app, homePath, terminalWorkspaceRuntime: runtime as never, terminalRuntimeOwnerIds: [owner],
      terminalAgentServices: {
        agents: { run }, status: {}, verbs: {}, waiter: {}, templates: {}, inputActivity: {},
      } as never,
      terminalWindowLayoutStore: {} as never, shellPreferencesStore: {} as never,
      chatRepository: null, canonicalChatExecutionRoots: null, gatewayCollaboration: null, notifyOwner: () => undefined,
    });
    const post = (path: string, token: string, request: Record<string, unknown> = {}, proof?: Record<string, string>) => app.request(path, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...proof },
      body: JSON.stringify({ name: "worker", argv: ["/bin/sh"], ...request }),
    }, { incoming: { socket: { remoteAddress: "127.0.0.1" } } });

    expect((await post("/api/terminal/spawn", paneToken, { parent: child })).status).toBe(403);
    expect((await post("/api/agents/spawn", paneToken, { parent })).status).toBe(401);
    expect(run).not.toHaveBeenCalled();

    const spawn = await post("/api/terminal/spawn", paneToken, { parent });
    expect(spawn.status).toBe(201);
    expect(await spawn.json()).toMatchObject({ ref: child, parent });
    expect(run).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parent, expectedParentIncarnation: tab.incarnation }));

    current = false;
    expect((await post("/api/terminal/spawn", paneToken, { parent })).status).toBe(401);
    expect(run).toHaveBeenCalledTimes(1);

    expect((await post("/api/terminal/spawn", ownerToken)).status).toBe(403);
    const ownerProof = {
      "x-platform-user-id": owner,
      "x-platform-verified": createHmac("sha256", ownerToken).update(owner).digest("hex"),
    };
    expect((await post("/api/terminal/spawn", ownerToken, {}, ownerProof)).status).toBe(201);
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ noParent: true }));
  } finally {
    credentials.close();
    vi.unstubAllEnvs();
    await rm(homePath, { recursive: true, force: true });
  }
});

import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { claudePermissionOutput, describePermissionRequest, localBridgeConnection, requestApproval } from "../../../packages/gateway/src/agents/approval-bridge.js";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentsApprovalRoutes } from "../../../packages/gateway/src/agents/routes/approvals.js";
import { registerAgentBridges } from "../../../packages/gateway/src/shell/agent-session-bridges.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const CALLER = { sessionName: `matrix-w-${"2".repeat(32)}`, paneId: "3" };
const PAYLOAD = { session_id: "sess-1", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "git push origin main" } };
const TOKEN = "t".repeat(64);

describe("approval bridge (real bridge client, real routes, loopback server)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let close: () => Promise<void>;
  let gatewayUrl: string;
  let home: string;

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main" });
    const app = new Hono();
    app.use("*", authMiddleware("owner-runtime-token-that-is-long", { localTerminalAgentToken: () => TOKEN }));
    app.route("/api/agents", createAgentsApprovalRoutes(createAgentsRouteContext({
      enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "configured-container" }), ownerIds: [OWNER],
      resolveCaller: async (caller) => (caller.paneId === CALLER.paneId ? { workspaceId: "w1", tabId: "t1", incarnation: `ti_${"2".repeat(32)}` } : undefined),
      isHuman: () => false,
    })));
    const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    if (!server.listening) await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no address");
    gatewayUrl = `http://127.0.0.1:${address.port}`;
    close = () => new Promise<void>((resolve) => server.close(() => resolve()));
    home = await mkdtemp(join(tmpdir(), "ws4-bridge-"));
  });
  afterEach(async () => {
    await close();
    await services.close();
    await fixture.close();
    await rm(home, { recursive: true, force: true });
  });

  async function waitForApproval(): Promise<{ id: string; revision: number; actionDigest: string; sessionGeneration: string }> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const items = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items;
      const target = items[0]?.target;
      if (target?.kind === "approval") return services.approvals.get(OWNER, target.approvalId);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("approval never registered");
  }

  it("returns a human decision from another surface to the hook and marks it applied", async () => {
    const pending = requestApproval({ connection: { gatewayUrl, token: TOKEN }, caller: CALLER, harness: "claude", payload: PAYLOAD, holdMs: 10_000 });
    const approval = await waitForApproval();
    expect(approval).toMatchObject({ actionSummary: "Bash: git push origin main", sessionGeneration: "sess-1" });
    await services.approvals.decide(OWNER, approval.id, {
      decision: "allow_once", actionDigest: approval.actionDigest, sessionGeneration: approval.sessionGeneration,
      revision: approval.revision, clientRequestId: "bridge-test-1", device: "iphone",
    }, { kind: "human", via: "mobile_action", device: "iphone" });
    expect(await pending).toBe("allow_once");
    expect((await services.approvals.get(OWNER, approval.id)).state).toBe("applied");
    expect(JSON.parse(claudePermissionOutput("allow_once", PAYLOAD))).toEqual({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
    expect(JSON.parse(claudePermissionOutput("deny", PAYLOAD)).hookSpecificOutput.decision).toEqual({ behavior: "deny", message: "Denied in Matrix" });
  });

  it("returns no decision when the hold passes, so the pane prompts (APR-4)", async () => {
    const decision = await requestApproval({ connection: { gatewayUrl, token: TOKEN }, caller: CALLER, harness: "claude", payload: PAYLOAD, holdMs: 5_000 });
    expect(decision).toBeNull();
    const items = (await services.inbox.list(OWNER, { filter: "all", limit: 10 })).items;
    expect(items[0]).toMatchObject({ title: "Answer in the pane" });
  }, 15_000);

  it("fails closed (no decision) when the gateway refuses, e.g. the flag is off", async () => {
    await expect(requestApproval({ connection: { gatewayUrl: "http://127.0.0.1:9", token: TOKEN }, caller: CALLER, harness: "claude", payload: PAYLOAD, holdMs: 5_000 }))
      .rejects.toThrow();
  });

  it("binds the digest to the exact request", () => {
    const a = describePermissionRequest(PAYLOAD);
    const b = describePermissionRequest({ ...PAYLOAD, tool_input: { command: "git push --force" } });
    expect(a.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(a.digest).not.toBe(b.digest);
  });

  it("reads the local token only from an owner-only file", async () => {
    expect(await localBridgeConnection({ HOME: home })).toBeNull();
    await mkdir(join(home, ".cache", "matrix"), { recursive: true });
    const path = join(home, ".cache", "matrix", "terminal-agent.token");
    await writeFile(path, "a".repeat(64));
    await chmod(path, 0o644);
    expect(await localBridgeConnection({ HOME: home })).toBeNull();
    await chmod(path, 0o600);
    expect(await localBridgeConnection({ HOME: home, PORT: "4123" })).toEqual({ gatewayUrl: "http://127.0.0.1:4123", token: "a".repeat(64) });
  });

  it("registers a blocking PermissionRequest hook beside the status hook, once", async () => {
    const command = "/opt/matrix/bin/matrix-agent-bridge";
    await registerAgentBridges({ homePath: home, command });
    await registerAgentBridges({ homePath: home, command });
    const claude = JSON.parse(await readFile(join(home, ".claude", "settings.json"), "utf8"));
    const hooks = claude.hooks.PermissionRequest.flatMap((entry: { hooks: unknown[] }) => entry.hooks);
    expect(hooks).toEqual([
      { type: "command", command: `${command} claude PermissionRequest`, async: true, timeout: 5 },
      { type: "command", command: `${command} claude PermissionRequest approval`, timeout: 135 },
    ]);
  });
});

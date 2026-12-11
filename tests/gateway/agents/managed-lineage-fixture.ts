import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { AgentNodeSchema } from "@matrix-os/contracts/agents-orchestration";
import type { TerminalRef, TerminalTab, TerminalWorkspace } from "@matrix-os/contracts";
import { vi } from "vitest";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { requireRequestPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { clearOperationHandlers } from "../../../packages/gateway/src/public-api/operation-handlers.js";
import { startAgentsStudio } from "../../../packages/gateway/src/server/agents-routes.js";
import { createTerminalAgentServices } from "../../../packages/gateway/src/terminal-agent/services.js";
import { createTerminalAgentRegistry } from "../../../packages/gateway/src/terminal-agent/registry.js";
import { createTerminalTabCredentials } from "../../../packages/gateway/src/terminal-agent/tab-credential.js";
import { registerShellTerminalRoutes } from "../../../packages/gateway/src/server/shell-terminal-routes.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const WORKSPACE = `tws_${"1".repeat(32)}`;
export const PARENT = { workspaceId: WORKSPACE, tabId: `tt_${"1".repeat(32)}` };
const OWNER_TOKEN = "fixture-owner-runtime-bearer";
const at = "2026-12-11T12:00:00.000Z";

export async function managedLineageFixture(options: {
  beforeProjection?: () => Promise<void>;
  afterVerify?: () => Promise<void>;
} = {}) {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-managed-lineage-"));
  const { db, close } = await createAgentsTestDb();
  vi.stubEnv("MATRIX_USER_ID", OWNER);
  vi.stubEnv("MATRIX_AUTH_TOKEN", OWNER_TOKEN);
  vi.stubEnv("MATRIX_FLAGS", "studio_v2,studio_v2_terminals");
  const tab = (n: number, name: string): TerminalTab => ({
    id: `tt_${n.toString(16).repeat(32)}`, workspaceId: WORKSPACE, incarnation: `ti_${n.toString(16).repeat(32)}`,
    name, cwd: "", accessScope: "owner", status: "running", revision: 1, order: n,
    createdAt: at, updatedAt: at,
  });
  const origin = { ...tab(1, "Coordinator"), agent: { providerId: "claude" } };
  const unrelated = tab(2, "Worker");
  const tabs: TerminalTab[] = [origin, unrelated];
  const workspace = (): TerminalWorkspace => ({
    id: WORKSPACE, scope: "main", status: "running", revision: 1,
    canonicalSize: { cols: 100, rows: 30 }, tabs: [...tabs], createdAt: at, updatedAt: at,
  });
  const runtime = {
    listWorkspaces: async () => [workspace()],
    ensureWorkspace: vi.fn(async () => workspace()),
    listAgentStatuses: async () => tabs.map(({ id }) => ({
      ref: { workspaceId: WORKSPACE, tabId: id }, status: "idle" as const, source: "reporter" as const, reportedAt: at,
    })),
    createTab: vi.fn(async (_id: string, input: { name: string }) => {
      const created = tab(tabs.length + 1, input.name);
      tabs.push(created);
      return created;
    }),
    terminateTab: vi.fn(async () => undefined),
    writeInput: vi.fn(async (_ref: TerminalRef, _text: string, _incarnation: string) => undefined),
    getSnapshot: async () => undefined,
  };
  const admit = async <T>(_owner: string, _target: string | undefined, _kind: string, operation: () => Promise<T>) => operation();
  const projectAdmission = { withWorkspace: admit, withProject: admit };
  const terminalAgents = createTerminalAgentServices({
    runtime: runtime as never, homePath, terminalOwnerIds: [OWNER], projectAdmission,
  });
  const registry = createTerminalAgentRegistry({ homePath });
  const credentials = createTerminalTabCredentials();
  let handle: Awaited<ReturnType<typeof startAgentsStudio>> | undefined;
  try {
    const app = new Hono();
    app.use("*", authMiddleware(OWNER_TOKEN, {
      async verifyTerminalTabToken(token) {
        const verified = await credentials.verifyBinding(token);
        if (verified) await options.afterVerify?.();
        return verified;
      },
    }));
    registerShellTerminalRoutes({
      app, homePath, terminalWorkspaceRuntime: runtime as never, terminalRuntimeOwnerIds: [OWNER],
      terminalAgentServices: terminalAgents, terminalWindowLayoutStore: {} as never,
      shellPreferencesStore: {} as never, chatRepository: null, canonicalChatExecutionRoots: null,
      gatewayCollaboration: null, notifyOwner: () => undefined,
    });
    handle = await startAgentsStudio({
      app, upgradeWebSocket: () => () => new Response(null), kysely: db, ownerIds: [OWNER], ownerId: OWNER,
      requirePrincipal: requireRequestPrincipal, homePath, terminalAgents,
      env: { MATRIX_FLAGS: "studio_v2,studio_v2_agents", MATRIX_HANDLE: "main", MATRIX_RUNTIME_SLOT: "primary" },
      ports: {
        get: (port: { id: string }) => port.id === "public-api.featureGate" && options.beforeProjection
          ? { async isEnabled() { await options.beforeProjection!(); return true; } }
          : null,
        provide() {}, clear() {},
      },
    } as never);

    async function issueCredential(pane: TerminalTab) {
      let token = "";
      const lifetime = new AbortController();
      await credentials.launch(async ({ env }) => {
        token = env.MATRIX_TERMINAL_TOKEN;
        return { tab: pane, lifetime: { signal: lifetime.signal, isCurrent: async () =>
          tabs.find(({ id }) => id === pane.id)?.incarnation === pane.incarnation } };
      });
      return token;
    }
    const token = await issueCredential(origin);
    const spawn = (parent: TerminalRef, credential = token, task?: string) => app.request("/api/terminal/spawn", {
      method: "POST",
      headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
      body: JSON.stringify({ parent, name: "Worker", argv: ["fixture-worker"], task }),
    }, { incoming: { socket: { remoteAddress: "127.0.0.1" } } });
    const ownerRequest = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input, "https://matrix.test");
      const headers = new Headers(init?.headers);
      headers.set("authorization", `Bearer ${OWNER_TOKEN}`);
      return app.request(`${url.pathname}${url.search}`, { ...init, headers });
    };
    const readNodes = async () => {
      const response = await ownerRequest("/api/agents/nodes");
      if (!response.ok) throw new Error(`Agents inventory returned ${response.status}`);
      return AgentNodeSchema.array().parse((await response.json()).nodes);
    };
    return { origin, unrelated, tabs, registry, runtime, spawn, issueCredential, readNodes, ownerRequest, dispose, tab };
  } catch (error: unknown) {
    await dispose();
    throw error;
  }

  async function dispose() {
    credentials.close();
    await handle?.close?.();
    await terminalAgents.close();
    await close();
    await rm(homePath, { recursive: true, force: true });
    clearOperationHandlers();
    vi.unstubAllEnvs();
  }
}

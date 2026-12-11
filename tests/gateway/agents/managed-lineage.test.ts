import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { AgentNodeSchema, spawnedNodeId } from "@matrix-os/contracts/agents-orchestration";
import type { TerminalRef, TerminalTab, TerminalWorkspace } from "@matrix-os/contracts";
import { expect, it, vi } from "vitest";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { requireRequestPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { startAgentsStudio } from "../../../packages/gateway/src/server/agents-routes.js";
import { createTerminalAgentServices } from "../../../packages/gateway/src/terminal-agent/services.js";
import { createTerminalAgentRegistry } from "../../../packages/gateway/src/terminal-agent/registry.js";
import { createTerminalTabCredentials, getVerifiedAgentTerminal } from "../../../packages/gateway/src/terminal-agent/tab-credential.js";
import { createTerminalSpawnRoutes } from "../../../packages/gateway/src/terminal/spawn-routes.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const WORKSPACE = `tws_${"1".repeat(32)}`;
const PARENT = { workspaceId: WORKSPACE, tabId: `tt_${"1".repeat(32)}` };
const OWNER_TOKEN = "fixture-owner-runtime-bearer";
const at = "2026-12-11T12:00:00.000Z";

it("projects workers from the credential-bound terminal spawn into the owner node tree", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-managed-lineage-"));
  const { db, close } = await createAgentsTestDb();
  vi.stubEnv("MATRIX_USER_ID", OWNER);
  vi.stubEnv("MATRIX_AUTH_TOKEN", OWNER_TOKEN);
  const tab = (n: number, name: string): TerminalTab => ({
    id: `tt_${n.toString(16).repeat(32)}`, workspaceId: WORKSPACE, incarnation: `ti_${n.toString(16).repeat(32)}`,
    name, cwd: "", accessScope: "owner", status: "running", revision: 1, order: n,
    createdAt: at, updatedAt: at,
  });
  const origin = { ...tab(1, "Coordinator"), agent: { providerId: "claude" } };
  const unrelated = tab(2, "Worker");
  const tabs: TerminalTab[] = [origin, unrelated];
  const workspace = (): TerminalWorkspace => ({
    id: WORKSPACE, scope: "main", name: "Main", status: "running", revision: 1,
    canonicalSize: { cols: 100, rows: 30 }, tabs: [...tabs], createdAt: at, updatedAt: at,
  });
  const runtime = {
    listWorkspaces: async () => [workspace()],
    ensureWorkspace: async () => workspace(),
    listAgentStatuses: async () => [],
    createTab: vi.fn(async (_id: string, input: { name: string }) => {
      const created = tab(tabs.length + 1, input.name);
      tabs.push(created);
      return created;
    }),
    terminateTab: vi.fn(async () => undefined),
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
    app.use("*", authMiddleware(OWNER_TOKEN, { verifyTerminalTabToken: credentials.verify }));
    app.route("/api/terminal", createTerminalSpawnRoutes({
      agents: terminalAgents.agents, verbs: terminalAgents.verbs, waiter: terminalAgents.waiter,
      registry, workspaces: { list: runtime.listWorkspaces }, status: terminalAgents.status,
      getPrincipal: requireRequestPrincipal, projectAdmission, terminalOwnerIds: [OWNER], enabled: () => true,
      agentTerminal: getVerifiedAgentTerminal,
    }));
    handle = await startAgentsStudio({
      app, upgradeWebSocket: () => () => new Response(null), kysely: db, ownerIds: [OWNER], ownerId: OWNER,
      requirePrincipal: requireRequestPrincipal, homePath, terminalAgents,
      env: { MATRIX_FLAGS: "studio_v2,studio_v2_agents", MATRIX_HANDLE: "main", MATRIX_RUNTIME_SLOT: "primary" },
      ports: { get: () => null, provide() {}, clear() {} },
    } as never);

    let token = "";
    const originLifetime = new AbortController();
    await credentials.launch(async ({ env }) => {
      token = env.MATRIX_TERMINAL_TOKEN;
      return { tab: origin, lifetime: { signal: originLifetime.signal, isCurrent: async () => tabs[0]?.incarnation === origin.incarnation } };
    });
    const spawn = (parent: TerminalRef) => app.request("/api/terminal/spawn", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ parent, name: "Worker", argv: ["fixture-worker"] }),
    }, { incoming: { socket: { remoteAddress: "127.0.0.1" } } });
    const readNodes = async () => {
      const response = await app.request("/api/agents/nodes", { headers: { authorization: `Bearer ${OWNER_TOKEN}` } });
      expect(response.status).toBe(200);
      return AgentNodeSchema.array().parse((await response.json()).nodes);
    };

    expect(await readNodes()).toEqual([]);
    expect((await spawn({ workspaceId: WORKSPACE, tabId: unrelated.id })).status).toBe(403);
    expect(runtime.createTab).not.toHaveBeenCalled();
    expect((await spawn(PARENT)).status).toBe(201);
    expect((await spawn(PARENT)).status).toBe(201);
    const parentId = spawnedNodeId("main", PARENT, origin.incarnation!);
    const nodes = await readNodes();
    expect(nodes).toHaveLength(3);
    expect(nodes.find(({ id }) => id === parentId)).toMatchObject({ name: "Coordinator", harness: "claude", parentNodeId: null });
    expect(nodes.filter(({ parentNodeId }) => parentNodeId === parentId).map(({ tabId }) => tabId).sort())
      .toEqual(tabs.slice(2).map(({ id }) => id).sort());
    expect(nodes.some(({ tabId }) => tabId === unrelated.id)).toBe(false);
    expect((await registry.children(PARENT)).map(({ ref }) => ref.tabId)).toEqual(tabs.slice(2).map(({ id }) => id));

    // The returned child was replaced before lineage was observed. Its replacement
    // cannot inherit the original worker's parent just because the tab ID matches.
    runtime.createTab.mockImplementationOnce(async (_id, input) => {
      const original = tab(5, input.name);
      tabs.push({ ...original, incarnation: `ti_${"f".repeat(32)}` });
      return original;
    });
    expect((await spawn(PARENT)).status).toBe(201);
    expect((await readNodes()).map(({ id }) => id).sort()).toEqual(nodes.map(({ id }) => id).sort());
  } finally {
    credentials.close();
    await handle?.close?.();
    await terminalAgents.close();
    await close();
    await rm(homePath, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
}, 25_000);

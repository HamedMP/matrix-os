import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createWorkspaceRoutes } from "../../packages/gateway/src/workspace-routes.js";

const homes: string[] = [];
afterEach(async () => { for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true }); });

it("lists Terminal-only native agents such as Hermes and Antigravity after the Chat agents", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "matrix-agents-route-")); homes.push(homePath);
  const native = [
    { id: "hermes", command: "hermes", displayName: "Hermes", installState: "installed", installed: true, authState: "unknown", workspaceCompatibility: "not_applicable", errorCode: null },
    { id: "antigravity", command: "agy", displayName: "Antigravity", installState: "missing", installed: false, authState: "unknown", workspaceCompatibility: "not_applicable", errorCode: "agent_missing" },
  ] as const;
  const app = createWorkspaceRoutes({
    homePath,
    agentLauncher: { detectAgentInstallations: vi.fn(async () => ({ agents: [{ id: "codex" }] })) } as never,
    terminalNativeStatuses: vi.fn(async () => [...native]),
  });
  const body = await (await app.request("/api/agents")).json() as { agents: Array<{ id: string; installState?: string }> };
  expect(body.agents.map((agent) => agent.id)).toEqual(["codex", "hermes", "antigravity"]);
  expect(body.agents.at(-1)).toMatchObject({ id: "antigravity", installState: "missing" });
});

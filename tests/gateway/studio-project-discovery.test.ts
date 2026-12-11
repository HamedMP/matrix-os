import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader, type TerminalTab, type TerminalWorkspace } from "@matrix-os/contracts";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { expect, it, onTestFinished, vi } from "vitest";
import { createProjectManager } from "../../packages/gateway/src/project-manager.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";
import { createWorkspaceRoutes } from "../../packages/gateway/src/workspace-routes.js";
import type { TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

const proofBoundary = vi.hoisted(() => ({ afterRead: undefined as ((cwd: string) => void) | undefined }));
vi.mock("@matrix-os/terminal-runtime", async (load) => {
  const actual = await load<typeof import("@matrix-os/terminal-runtime")>();
  return {
    ...actual,
    async readHostedCheckoutProof(...args: Parameters<typeof actual.readHostedCheckoutProof>) {
      const proof = await actual.readHostedCheckoutProof(...args);
      proofBoundary.afterRead?.(args[2]);
      return proof;
    },
  };
});

const exec = promisify(execFile);
const ownerId = "fixture-owner";
const workspaceId = `tws_${"c".repeat(32)}`;
const stamp = "2026-12-11T00:00:00.000Z";

function tab(token: string, cwd: string, accessScope: TerminalTab["accessScope"] = "owner"): TerminalTab {
  return {
    id: `tt_${token.repeat(32)}`, workspaceId, incarnation: `ti_${token.repeat(32)}`,
    name: "Fixture", cwd, status: "running", accessScope, revision: 1, order: 0, createdAt: stamp, updatedAt: stamp,
  };
}

it("registers the physical Git root of verified terminal launches and leaves plain shells and stale panes unregistered", async () => {
  const homePath = await mkdtemp(join(tmpdir(), "studio-project-discovery-"));
  onTestFinished(() => rm(homePath, { recursive: true, force: true }));
  const engine = await createTestPGlite();
  const db = new Kysely({ dialect: engine.dialect });
  onTestFinished(() => db.destroy());
  vi.stubEnv("MATRIX_USER_ID", ownerId);
  vi.stubEnv("MATRIX_MACHINE_ID", "fixture-machine");
  vi.stubEnv("MATRIX_RUNTIME_SLOT", "laptop");
  onTestFinished(() => vi.unstubAllEnvs());

  await Promise.all(["repo/nested", "second", "plain", "chat", "replaced", "reused", "git-replaced", "retired"].map(path => mkdir(join(homePath, path), { recursive: true })));
  for (const path of ["repo", "second", "chat", "replaced", "reused", "git-replaced", "retired"]) {
    await exec("/usr/bin/git", ["init", "--quiet"], { cwd: join(homePath, path), timeout: 5_000 });
  }
  const tabs = [tab("a", "repo/nested"), tab("b", "repo"), tab("c", "second"), tab("d", "plain"), tab("e", "chat", "chat"), tab("f", "replaced"), tab("7", "reused"), tab("8", "git-replaced"), tab("9", "retired")];
  const workspaces = [{ id: workspaceId, scope: "main", tabs }] as TerminalWorkspace[];
  let onRecheck: (() => Promise<void>) | undefined;
  let reads = 0;
  const runtime = { listWorkspaces: async () => {
    if (++reads === 2) await onRecheck?.();
    return workspaces;
  } } as TerminalRuntimeSocketClient;
  const projectManager = createProjectManager({ homePath, runtimeSlot: "laptop", ownerDatabase: () => db });
  const app = new Hono().use("*", (context, next) => {
    markAuthContextReady(context);
    setPlatformVerifiedPrincipal(context, ownerId);
    return next();
  }).route("/", createWorkspaceRoutes({ homePath, projectManager, terminalRuntime: runtime, folderRuntimeOwnerId: ownerId }));
  const here = { ownerId, machineId: "fixture-machine", runtimeSlot: "laptop" };
  const discover = (terminals: { workspaceId: string; tabId: string; incarnation?: string }[], expected = here) =>
    app.request("/api/projects/terminal-discovery", {
      method: "POST",
      headers: { "content-type": "application/json", [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(expected) },
      body: JSON.stringify({ terminals }),
    });
  const ref = ({ workspaceId, id, incarnation }: TerminalTab) => ({ workspaceId, tabId: id, incarnation });
  const input = tabs.slice(0, 6).map(ref);
  input[5] = { ...input[5]!, incarnation: `ti_${"0".repeat(32)}` };

  expect((await discover(input, { ...here, runtimeSlot: "primary" })).status).toBe(409);
  const first = await discover(input);
  expect(first.status).toBe(200);
  const result = await first.json();
  expect(result).toEqual({ projects: [
    { path: "repo", projectId: expect.stringMatching(/^proj_/), projectSlug: expect.any(String) },
    { path: "second", projectId: expect.stringMatching(/^proj_/), projectSlug: expect.any(String) },
  ] });
  expect(result.projects[0].projectId).not.toBe(result.projects[1].projectId);
  expect(await (await discover(input)).json()).toEqual(result);
  reads = 0;
  onRecheck = async () => { tabs[6] = { ...tabs[6]!, incarnation: `ti_${"9".repeat(32)}` }; };
  expect(await (await discover([ref(tabs[6]!)])).json()).toEqual({ projects: [] });
  reads = 0;
  onRecheck = async () => {
    const cwd = join(homePath, "git-replaced");
    await rename(join(cwd, ".git"), join(cwd, ".git-old"));
    await exec("/usr/bin/git", ["init", "--quiet"], { cwd, timeout: 5_000 });
  };
  expect(await (await discover([ref(tabs[7]!)])).json()).toEqual({ projects: [] });
  onRecheck = undefined;
  let probes = 0;
  onTestFinished(() => { proofBoundary.afterRead = undefined; });
  proofBoundary.afterRead = cwd => {
    if (cwd === "retired" && ++probes === 2) tabs[8] = { ...tabs[8]!, incarnation: `ti_${"0".repeat(32)}` };
  };
  expect(await (await discover([ref(tabs[8]!)])).json()).toEqual({ projects: [] });
  expect(probes).toBe(2);
  const projects = await projectManager.listManagedProjects({ ownerScope: { type: "user", id: ownerId } });
  expect(projects.projects.map(({ localPath }) => localPath).sort()).toEqual([join(homePath, "repo"), join(homePath, "second")]);
});

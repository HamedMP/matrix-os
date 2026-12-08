import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { createTerminalDirectoryRoutes } from "../../packages/gateway/src/terminal-search/directory-routes.js";
import { TerminalRuntimeSocketClient } from "../../packages/terminal-runtime/src/socket-client.js";
import { TerminalRuntimeSocketServer } from "../../packages/terminal-runtime/src/socket-server.js";
import { createTerminalDirectory } from "../../packages/terminal-runtime/src/terminal-directory.js";
import { TerminalWorkspaceStore } from "../../packages/terminal-runtime/src/workspace-store.js";
import { createUnixSocketTempDir } from "../helpers/unix-socket-temp.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function setup(tabs: number) {
  const homePath = await mkdtemp(join(tmpdir(), "mgd-"));
  await mkdir(join(homePath, "system"), { recursive: true });
  cleanups.push(() => rm(homePath, { recursive: true, force: true }));
  const store = new TerminalWorkspaceStore({ homePath });
  const workspace = await store.ensureWorkspace();
  for (let i = 0; i < tabs; i += 1) await store.createTab(workspace.id, { name: `tab ${i + 1}`, cwd: "" });
  const directory = await createUnixSocketTempDir();
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const socketPath = join(directory, "rt.sock");
  const server = new TerminalRuntimeSocketServer({ socketPath, runtime: { listWorkspaces: async () => [] } as never, directory: createTerminalDirectory({ store }) });
  await server.start();
  cleanups.push(() => server.close());
  return new TerminalRuntimeSocketClient({ socketPath });
}

function app(runtime: TerminalRuntimeSocketClient, userId = "owner") {
  const hono = new Hono();
  hono.route("/api/terminal/directory", createTerminalDirectoryRoutes({
    runtime, getPrincipal: () => ({ userId, source: "jwt" }), terminalOwnerIds: ["owner"], enabled: () => true,
  }));
  return hono;
}

describe("GET /api/terminal/directory", () => {
  // Detects a flag check that is not awaited: a pending Promise is truthy and would leave the route on.
  it("answers 503 when the async feature gate says off", async () => {
    const client = await setup(1);
    const hono = new Hono();
    hono.route("/api/terminal/directory", createTerminalDirectoryRoutes({
      runtime: client, getPrincipal: () => ({ userId: "owner", source: "jwt" }), terminalOwnerIds: ["owner"], enabled: async () => false,
    }));
    expect((await hono.request("/api/terminal/directory")).status).toBe(503);
  });

  it("lists this computer's terminals with addresses, paginated", async () => {
    const client = await setup(3);
    const first = await app(client).request("/api/terminal/directory?limit=2");
    expect(first.status).toBe(200);
    const page = await first.json() as { entries: Array<{ localAddress: string }>; nextCursor: string | null };
    expect(page.entries.map((entry) => entry.localAddress)).toEqual(["main/1", "main/2"]);
    expect(page.nextCursor).toBe("2");
    const second = await (await app(client).request(`/api/terminal/directory?limit=2&cursor=${page.nextCursor}`)).json() as typeof page;
    expect(second.entries.map((entry) => entry.localAddress)).toEqual(["main/3"]);
    expect(second.nextCursor).toBeNull();
  });

  // Fault detected (review of #4088): a tab bound to a Chat was listed, but the
  // WebSocket route refuses it without Chat context, so its address link could not connect.
  it("leaves terminals bound to a Chat out, asking at most 100 refs per lookup", async () => {
    const client = await setup(150);
    const all = await client.directory();
    const boundKeys = new Set([all[1]!, all[120]!].map((entry) => `${entry.ref.workspaceId}:${entry.ref.tabId}`));
    const asked: number[] = [];
    const hono = new Hono();
    hono.route("/api/terminal/directory", createTerminalDirectoryRoutes({
      runtime: client, getPrincipal: () => ({ userId: "owner", source: "jwt" }), terminalOwnerIds: ["owner"], enabled: () => true,
      listChatBoundRefs: async (principal, refKeys) => {
        expect(principal.userId).toBe("owner");
        asked.push(refKeys.length);
        return refKeys.filter((key) => boundKeys.has(key));
      },
    }));
    const page = await (await hono.request("/api/terminal/directory?limit=200")).json() as { entries: Array<{ localAddress: string }> };
    expect(page.entries).toHaveLength(148);
    expect(page.entries.map((entry) => entry.localAddress)).not.toContain(all[1]!.localAddress);
    expect(page.entries.map((entry) => entry.localAddress)).not.toContain(all[120]!.localAddress);
    expect(Math.max(...asked)).toBeLessThanOrEqual(100);
  });

  it("answers a generic 503 when the Chat binding lookup fails", async () => {
    const client = await setup(1);
    const hono = new Hono();
    hono.route("/api/terminal/directory", createTerminalDirectoryRoutes({
      runtime: client, getPrincipal: () => ({ userId: "owner", source: "jwt" }), terminalOwnerIds: ["owner"], enabled: () => true,
      listChatBoundRefs: async () => { throw new Error("connect ECONNREFUSED postgres"); },
    }));
    const res = await hono.request("/api/terminal/directory");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "runtime_unavailable" });
  });

  it("directory 403 for collaborators", async () => {
    const client = await setup(1);
    const res = await app(client, "collaborator").request("/api/terminal/directory");
    expect(res.status).toBe(403);
  });

  it("rejects bad query params without echoing validation details", async () => {
    const client = await setup(1);
    for (const query of ["limit=0", "limit=201", "cursor=-1", "cursor=abc", "extra=1"]) {
      const res = await app(client).request(`/api/terminal/directory?${query}`);
      expect(res.status, query).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
  });
});

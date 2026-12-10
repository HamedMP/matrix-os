// Detects (Herdr import phase 3, WS-1 decision): an older browser/Electron client receiving
// an adopted Herdr space (or a ref it cannot resolve) in snapshots, incremental events or a
// resnapshot after reconnect; the owner's opted-in client missing it; and the list route
// leaking it without `scopes=herdr` or through preview delegation.
import { describe, expect, it, vi } from "vitest";
import { createTerminalEventHub, type TerminalEventFrame } from "../../packages/gateway/src/terminal-agent/events.js";
import { createTerminalAgentStatusSource } from "../../packages/gateway/src/terminal-agent/status-source.js";
import { createTerminalWorkspaceRoutes, terminalRuntimeRefAccess } from "../../packages/gateway/src/shell/workspace-routes.js";

const MAIN = "tws_0123456789abcdef0123456789abcdef";
const HERDR = "tws_fedcba9876543210fedcba9876543210";
const stamp = "2026-12-10T10:00:00.000Z";
const tab = (workspaceId: string, id: string, name: string) => ({
  id, workspaceId, name, cwd: "", status: "running", revision: 1, order: 0, accessScope: "owner", createdAt: stamp, updatedAt: stamp,
});
const base = { canonicalSize: { cols: 80, rows: 24 }, status: "running", revision: 1, createdAt: stamp, updatedAt: stamp };
const mainWs = (tabs: unknown[]) => ({ ...base, id: MAIN, scope: "main", tabs });
const herdrWs = (tabs: unknown[]) => ({
  ...base, id: HERDR, scope: "herdr", herdrSession: "default", herdrSpace: { id: "spe474ff3ac540877c875fedcb7c2b6d4a", name: "matrix-os" }, tabs,
});
const mainTab = tab(MAIN, "tt_0123456789abcdef0123456789abcdef", "shell");
const adopted = tab(HERDR, "tt_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "integration lead");
const adopted2 = tab(HERDR, "tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "qa-env");

function hubWith(initial: unknown[]) {
  let workspaces = initial;
  const calls: Array<{ includeHerdr?: boolean } | undefined> = [];
  const status = createTerminalAgentStatusSource({
    runtime: { listAgentStatuses: async () => [], listAgentFacts: async () => [] },
    ttlMs: 0,
  });
  const hub = createTerminalEventHub({
    runtime: { listWorkspaces: async (options) => { calls.push(options); return workspaces as never; } },
    status, autoStart: false,
  });
  return { hub, calls, set: (next: unknown[]) => { workspaces = next; } };
}

function names(frames: TerminalEventFrame[]): string[] {
  const out: string[] = [];
  for (const frame of frames) {
    if (frame.type === "snapshot") for (const entry of frame.tabs as Array<{ name: string }>) out.push(`snapshot:${entry.name}`);
    if (frame.type === "event" && frame.event.kind === "created") out.push(`created:${(frame.event as { tab: { name: string } }).tab.name}`);
  }
  return out;
}

describe("events stream: scopes=herdr", () => {
  it("projects adopted Herdr spaces only to subscribers that asked, on snapshots, increments and resnapshots", async () => {
    const h = hubWith([mainWs([mainTab]), herdrWs([adopted])]);
    const legacy: TerminalEventFrame[] = [];
    const opted: TerminalEventFrame[] = [];
    h.hub.subscribe({ send: (frame) => { legacy.push(frame); }, close: () => undefined, visible: (ref) => !h.hub.isHerdrWorkspace(ref.workspaceId) });
    h.hub.subscribe({ send: (frame) => { opted.push(frame); }, close: () => undefined });
    await h.hub.tick();
    expect(h.calls.every((options) => options?.includeHerdr === true)).toBe(true);
    expect(names(legacy)).toEqual(["snapshot:shell"]);
    expect(names(opted).sort()).toEqual(["snapshot:integration lead", "snapshot:shell"]);

    // An adopted tab appearing later is an incremental event only for the opted-in client.
    h.set([mainWs([mainTab]), herdrWs([adopted, adopted2])]);
    await h.hub.tick();
    expect(names(legacy)).toEqual(["snapshot:shell"]);
    expect(names(opted)).toContain("created:qa-env");

    // A reconnecting legacy client resnapshots without them too.
    const reconnect: TerminalEventFrame[] = [];
    h.hub.subscribe({ send: (frame) => { reconnect.push(frame); }, close: () => undefined, visible: (ref) => !h.hub.isHerdrWorkspace(ref.workspaceId) });
    await h.hub.tick();
    expect(names(reconnect)).toEqual(["snapshot:shell"]);
    expect(JSON.stringify(reconnect)).not.toContain(HERDR);
    expect(JSON.stringify(legacy)).not.toContain(HERDR);
  });
});

describe("GET /api/terminal/workspaces and ref checks: scopes=herdr", () => {
  const OWNER = "user_owner";
  const runtime = {
    listWorkspaces: async ({ includeHerdr = false }: { includeHerdr?: boolean } = {}) =>
      (includeHerdr ? [mainWs([mainTab]), herdrWs([adopted])] : [mainWs([mainTab])]) as never,
  };
  const app = (user: string, preview?: string) => createTerminalWorkspaceRoutes({
    runtime: runtime as never,
    getPrincipal: () => ({ userId: user }) as never,
    ...(preview ? { getPreviewTerminalOwner: () => preview } : {}),
    terminalOwnerIds: [OWNER],
  });

  it("lists adopted spaces only for the owner that asked", async () => {
    const scopes = async (hono: ReturnType<typeof app>, query: string) =>
      ((await (await hono.request(`/workspaces${query}`)).json()) as { workspaces: Array<{ scope: string }> }).workspaces.map((workspace) => workspace.scope);
    expect(await scopes(app(OWNER), "")).toEqual(["main"]);
    expect(await scopes(app(OWNER), "?scopes=herdr")).toEqual(["main", "herdr"]);
    expect(await scopes(app("someone", OWNER), "?scopes=herdr")).toEqual(["main"]);
  });

  it("resolves an adopted tab as an ordinary owner ref, never through preview delegation", async () => {
    const ref = { workspaceId: HERDR, tabId: adopted.id };
    expect(await terminalRuntimeRefAccess({ userId: OWNER } as never, [OWNER], runtime, ref)).toBe("allowed");
    expect(await terminalRuntimeRefAccess({ userId: "someone" } as never, [OWNER], runtime, ref, OWNER)).toBe("not_found");
  });
});

describe("events stream: removal keeps the classification", () => {
  it("never sends a legacy subscriber the removal of an adopted tab or space it was never shown", async () => {
    const h = hubWith([mainWs([mainTab]), herdrWs([adopted])]);
    const legacy: TerminalEventFrame[] = [];
    h.hub.subscribe({ send: (frame) => { legacy.push(frame); }, close: () => undefined, visible: (ref) => !h.hub.isHerdrWorkspace(ref.workspaceId) });
    await h.hub.tick();
    h.set([mainWs([mainTab])]);
    await h.hub.tick();
    expect(JSON.stringify(legacy)).not.toContain(HERDR);
    expect(JSON.stringify(legacy)).not.toContain(adopted.id);
  });
});

describe("withWorkspace admission and the socket producer", () => {
  it("admits an adopted space for the owner only, without a project, and still admits projects through project admission", async () => {
    const { createTerminalWorkspaceProjectAdmission } = await import("../../packages/gateway/src/shell/workspace-routes.js");
    const project = { ...base, id: "tws_11111111111111111111111111111111", scope: "project", projectId: "proj_alpha", tabs: [] };
    const seen: Array<{ includeHerdr?: boolean } | undefined> = [];
    const withLegacyAdmission = vi.fn(async (_input: unknown, op: () => Promise<unknown>) => op());
    const admission = createTerminalWorkspaceProjectAdmission({
      runtime: { listWorkspaces: async (options?: { includeHerdr?: boolean }) => { seen.push(options); return (options?.includeHerdr ? [mainWs([]), project, herdrWs([adopted])] : [mainWs([]), project]) as never; } },
      projectOperationAdmission: { withLegacyAdmission } as never,
      terminalOwnerIds: ["user_owner"],
    });
    await expect(admission.withWorkspace("user_owner", HERDR, "write", async () => "ran")).resolves.toBe("ran");
    await expect(admission.withWorkspace("someone", HERDR, "write", async () => "ran")).rejects.toThrow();
    await expect(admission.withWorkspace("user_owner", project.id, "run", async () => "ran")).resolves.toBe("ran");
    expect(withLegacyAdmission).toHaveBeenCalledTimes(1);
    expect(seen.every((options) => options?.includeHerdr === true)).toBe(true);
  });

  it("the runtime socket leaves adopted spaces out unless the caller asks", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { TerminalRuntimeSocketServer } = await import("../../packages/terminal-runtime/src/socket-server.js");
    const { TerminalRuntimeSocketClient } = await import("../../packages/terminal-runtime/src/socket-client.js");
    const dir = await mkdtemp(join(tmpdir(), "matrix-herdr-scope-socket-"));
    const server = new TerminalRuntimeSocketServer({ socketPath: join(dir, "r.sock"), runtime: { listWorkspaces: async () => [mainWs([mainTab]), herdrWs([adopted])] } as never });
    await server.start();
    try {
      const client = new TerminalRuntimeSocketClient({ socketPath: join(dir, "r.sock") });
      const raw = await (client as unknown as { call(op: string, input: object): Promise<Array<{ scope: string }>> }).call("ListWorkspaces", {});
      expect(raw.map((workspace) => workspace.scope)).toEqual(["main"]);
      expect((await client.listWorkspaces({ includeHerdr: true })).map((workspace) => workspace.scope)).toEqual(["main", "herdr"]);
    } finally {
      await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("mixed gateway/runtime versions", () => {
  it("lists from a runtime that predates Herdr import (it refuses includeHerdr), instead of failing every ref lookup", async () => {
    const { TerminalRuntimeSocketClient } = await import("../../packages/terminal-runtime/src/socket-client.js");
    const { TerminalRuntimeError } = await import("../../packages/terminal-runtime/src/errors.js");
    const client = new TerminalRuntimeSocketClient({ socketPath: "/nonexistent.sock" });
    const calls: unknown[] = [];
    (client as unknown as { call: (op: string, input: object) => Promise<unknown> }).call = async (_op, input) => {
      calls.push(input);
      // The previous runtime's strict input schema: only {}.
      if (Object.keys(input).length > 0) throw new TerminalRuntimeError("invalid_request");
      return [mainWs([mainTab])];
    };
    expect((await client.listWorkspaces({ includeHerdr: true })).map((workspace) => workspace.scope)).toEqual(["main"]);
    expect(calls).toEqual([{ includeHerdr: true }, {}]);
  });
});

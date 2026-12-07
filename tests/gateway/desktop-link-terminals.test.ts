// Terminals on a linked desktop (spec 2716 layer 4): the owner lists, starts,
// reads, types into and ends them over HTTP, and watches them on the viewer
// socket. The desktop stand-in pipes through the real desktop-side guard.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { createDesktopLinkConsent } from "../../desktop/src/main/desktop-link/consent";
import { describe, expect, it, vi } from "vitest";
import { createHerdrAdapter } from "../../packages/gateway/src/herdr/adapter.js";
import { createDesktopLinkRegistry } from "../../packages/gateway/src/desktop-link/registry.js";
import { registerDesktopLinkTerminalSocket } from "../../packages/gateway/src/desktop-link/terminal-routes.js";
import { requireRequestPrincipal } from "../../packages/gateway/src/request-principal.js";
import { createTerminalLiveOwnership } from "../../packages/gateway/src/terminal-live-ownership.js";
import { createFakeHerdrCore } from "./fixtures/fake-herdr-core-server.js";
import { desktopLinkWorkspaceId } from "@matrix-os/contracts/desktop-link";
import { runCommand } from "citty";
import { createMachineClient, shellMachineCommand } from "../../packages/sync-client/src/cli/commands/shell-machine.js";
import { cleanup, dialMac, gateway, pair, LOCAL_TOKEN, OWNER, ownerHeaders, testMac } from "./fixtures/desktop-link-harness.js";

async function linkedMac(consent?: Parameters<typeof dialMac>[2]["consent"]) {
  const home = mkdtempSync(join(tmpdir(), "desktop-home-"));
  mkdirSync(join(home, "projects"));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const registry = createDesktopLinkRegistry({
    createAdapter: (open) => createHerdrAdapter({ open, captureQuietMs: 5, captureMaxMs: 150 }),
  });
  const ownership = createTerminalLiveOwnership();
  cleanup.push(() => ownership.close());
  const computer = await gateway({
    registry,
    extend: (app, upgradeWebSocket, links) => {
      const viewers = registerDesktopLinkTerminalSocket({
        app, upgradeWebSocket, registry: links, getPrincipal: requireRequestPrincipal, terminalOwnerIds: [OWNER],
        terminalLiveOwnership: ownership,
      });
      cleanup.push(() => viewers.drain());
    },
  });
  const core = createFakeHerdrCore();
  const mac = testMac();
  await pair(computer.http, mac);
  const link = dialMac(computer.base, mac, { revision: 1, core, guardHome: home, ...(consent ? { consent } : {}) });
  await link.ready();
  const path = `/api/desktop-link/machines/${mac.deviceId}/terminals`;
  return { ...computer, core, mac, link, path, home };
}

const json = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

describe("desktop terminals over HTTP", () => {
  it("starts a shell and an agent preset, lists them, reads and types, then ends one", async () => {
    const { http, core, path, mac } = await linkedMac();
    // Names the desktop would refuse are a 400 here, before the owner is asked.
    for (const name of ["Build", "my build", "t12"]) expect((await http(path, json({ name }))).status).toBe(400);
    const shell = await http(path, json({ cwd: "projects", name: "build" }));
    expect(shell.status).toBe(201);
    const { id, workspaceId, tabId } = await shell.json() as { id: string; workspaceId: string; tabId: string };
    expect(workspaceId).toBe(desktopLinkWorkspaceId(mac.deviceId));
    const agent = await http(path, json({ agent: "codex" }));
    expect(agent.status).toBe(201);

    const runs = core.calls.filter((call) => call.method === "terminal.run").map((call) => call.params);
    // The guard resolved the folder under the desktop's home and labelled both as started by the computer.
    expect(runs[0]).toMatchObject({ name: "build", labels: { "matrix.from": "matrix-demo" } });
    expect(String(runs[0]!.cwd)).toMatch(/projects$/);
    expect(runs[1]).toMatchObject({ line: "codex --no-daemon" });

    const listed = await (await http(path)).json() as { workspaceId: string; sessions: Array<{ id: string; tabId: string }> };
    expect(listed.sessions.map((session) => session.id)).toEqual(expect.arrayContaining([id]));
    // The ref returned at start is the one the listing reports, so a view can open it at once.
    expect(listed.sessions.find((session) => session.id === id)?.tabId).toBe(tabId);
    expect(listed.workspaceId).toBe(desktopLinkWorkspaceId(mac.deviceId));

    const screen = await http(`${path}/${id}/screen?lines=50`);
    expect(screen.status).toBe(200);
    expect(JSON.stringify(await screen.json())).toContain("ran build");

    expect((await http(`${path}/${id}/input`, json({ data: "ls\r" }))).status).toBe(200);
    await expect.poll(() => core.terminals.get(id)?.input.join("")).toContain("ls\r");

    expect((await http(`${path}/${id}/selected?tabId=${tabId}`, { method: "DELETE" })).status).toBe(200);
    expect(core.terminals.has(id)).toBe(false);
  });

  it("refuses what the desktop's guard refuses, and bad requests at the boundary", async () => {
    const { http, path, core } = await linkedMac();
    const outside = await http(path, json({ cwd: "/etc" }));
    expect(outside.status).toBe(403);
    expect(core.calls.some((call) => call.method === "terminal.run")).toBe(false);
    expect((await http(path, json({ agent: "claude", argv: ["sh"] }))).status).toBe(400);
    for (const argv of [[], [""], ["", "arg"], ["printf", "x".repeat(4097)], Array.from({ length: 65 }, () => "arg")]) {
      expect((await http(path, json({ argv }))).status).toBe(400);
    }
    expect(core.calls.some((call) => call.method === "terminal.run")).toBe(false);
    expect((await http(`${path}/not-an-id/screen`)).status).toBe(400);
    expect((await http(`/api/desktop-link/machines/zz/terminals`)).status).toBe(400);
  });

  it("limits how fast the computer starts terminals on one desktop", async () => {
    const { http, path } = await linkedMac();
    const statuses: number[] = [];
    for (let index = 0; index < 11; index += 1) statuses.push((await http(path, json({}))).status);
    expect(statuses.slice(0, 10).every((status) => status === 201)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it("answers desktop_offline once the desktop is gone, and refuses an org member", async () => {
    const { http, path, link } = await linkedMac();
    expect((await http(path, {}, ownerHeaders("org_member"))).status).toBe(403);
    link.socket.terminate();
    await expect.poll(async () => (await http(path)).status).toBe(503);
    expect(await (await http(path)).json()).toEqual({ error: "desktop_offline" });
  });
});

describe("The owner's refusal on the desktop", () => {
  // Fault detected (review): a refusal from the desktop (its guard or its owner) on kill,
  // screen or input came back as 503 "desktop offline", so callers retried it.
  it("answers 403 denied for a terminal the owner did not open to the computer", async () => {
    const owner = createDesktopLinkConsent({ ask: async () => false, fullAccess: async () => false, log: () => {} });
    const { http, path, core } = await linkedMac(owner);
    core.add("t9", { title: "the owner's own shell" });
    expect((await http(`${path}/t9/screen`)).status).toBe(403);
    expect((await http(`${path}/t9/input`, json({ data: "x" }))).status).toBe(403);
    const { sessions: [{ tabId }] } = await (await http(path)).json() as { sessions: Array<{ tabId: string }> };
    expect((await http(`${path}/t9/selected?tabId=${tabId}`, { method: "DELETE" })).status).toBe(403);
    expect(core.terminals.get("t9")?.input ?? []).toEqual([]);
  });
});

describe("Agents on the computer", () => {
  it("reach desktop terminals with the local terminal token, but cannot pair, remove or link a desktop", async () => {
    const { http, path, mac, base } = await linkedMac();
    const local = { authorization: `Bearer ${LOCAL_TOKEN}` };
    expect((await http("/api/desktop-link/machines", {}, local)).status).toBe(200);
    const started = await http(path, json({ argv: ["uname", "-s"] }), local);
    expect(started.status).toBe(201);
    const { id, tabId } = await started.json() as { id: string; tabId: string };
    expect((await http(`${path}/${id}/screen`, {}, local)).status).toBe(200);
    expect((await http(`${path}/${id}/input`, json({ data: "x" }), local)).status).toBe(200);
    expect((await http(`${path}/${id}/selected?tabId=${tabId}`, { method: "DELETE" }, local)).status).toBe(200);

    expect((await http("/api/desktop-pairing/challenge", json({ deviceId: mac.deviceId, revision: 1 }), local)).status).toBe(401);
    expect((await http(`/api/desktop-pairing/${mac.deviceId}`, { method: "DELETE", body: JSON.stringify({ revision: 1 }) }, local)).status).toBe(401);
    // Through a proxy it is not a local caller.
    expect((await http(path, {}, { ...local, "x-forwarded-for": "1.2.3.4" })).status).toBe(401);
    const link = dialMac(base, testMac(), { revision: 1, headers: local });
    await link.closed();
    expect(link.upgradeStatus()).toBe(401);
  });
});

describe("matrix shell machine", () => {
  it("lets an agent start, read, type into and end a desktop terminal by the desktop's name", async () => {
    const { base, core } = await linkedMac();
    const client = createMachineClient({ gatewayUrl: `http://${base}`, token: LOCAL_TOKEN });
    const machine = await client.resolve("hamed's macbook");
    const started = await client.run(machine.deviceId, { argv: ["uname", "-s"] });
    const id = String(started.id);
    expect(core.calls.find((call) => call.method === "terminal.run")?.params).toMatchObject({ argv: ["uname", "-s"] });
    expect(JSON.stringify(await client.read(machine.deviceId, id, 10))).toContain("ran uname");
    await client.input(machine.deviceId, id, "echo hi\r");
    await expect.poll(() => core.terminals.get(id)?.input.join("")).toContain("echo hi");
    await client.kill(machine.deviceId, id);
    await expect(client.resolve("no-such-mac")).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("preserves CLI arguments, honors draft input and reports a refused folder as denied", async () => {
    const { base, core } = await linkedMac();
    const output: string[] = [];
    const errors: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((line: unknown) => { output.push(String(line)); });
    const error = vi.spyOn(console, "error").mockImplementation((line: unknown) => { errors.push(String(line)); });
    cleanup.push(() => { log.mockRestore(); error.mockRestore(); process.exitCode = 0; });
    const flags = ["--gateway", `http://${base}`, "--token", LOCAL_TOKEN, "--json"];
    await runCommand(shellMachineCommand, { rawArgs: ["run", "Hamed's MacBook", ...flags, "--", "printf", "%s", ""] });
    expect(errors).toEqual([]);
    expect(core.calls.find((call) => call.method === "terminal.run")?.params).toMatchObject({ argv: ["printf", "%s", ""] });
    expect(JSON.parse(output.at(-1)!)).toMatchObject({ ok: true, data: { machine: "Hamed's MacBook" } });
    const id = JSON.parse(output.at(-1)!).data.id;
    await runCommand(shellMachineCommand, { rawArgs: ["send", "Hamed's MacBook", id, "editable draft", ...flags, "--no-enter"] });
    await expect.poll(() => core.terminals.get(id)?.input.join("")).toBe("editable draft");
    await runCommand(shellMachineCommand, { rawArgs: ["send", "Hamed's MacBook", id, " submit", ...flags] });
    await expect.poll(() => core.terminals.get(id)?.input.join("")).toBe("editable draft submit\r");
    await runCommand(shellMachineCommand, { rawArgs: ["run", "Hamed's MacBook", ...flags, "--cwd", "/etc"] });
    expect(errors.at(-1)).toContain("denied");
  });
});

describe("desktop terminal viewer socket", () => {
  it("keeps saved linked refs bound to the original terminal instance", async () => {
    const { http, base, path, core, mac } = await linkedMac();
    const { id, tabId } = await (await http(path, json({ name: "original" }))).json() as { id: string; tabId: string };
    const workspaceId = desktopLinkWorkspaceId(mac.deviceId);

    const viewer = (tab: string) => {
      const socket = new WebSocket(`ws://${base}/ws/desktop-link/terminal-v2?workspaceId=${workspaceId}&tabId=${tab}`, { headers: ownerHeaders() });
      const frames: Array<Record<string, unknown>> = [];
      cleanup.push(() => socket.terminate());
      socket.on("message", (data) => frames.push(JSON.parse(String(data)) as Record<string, unknown>));
      socket.on("error", () => {});
      return { socket, frames };
    };
    const first = viewer(tabId);
    await expect.poll(() => first.frames.find((frame) => frame.type === "attached")?.terminalRef).toEqual({ workspaceId, tabId });
    first.socket.terminate();

    core.add(id, { title: "replacement" });
    const listed = await (await http(path)).json() as { sessions: Array<{ id: string; tabId: string }> };
    const current = listed.sessions.find((entry) => entry.id === id)!;
    expect(current.tabId).not.toBe(tabId);
    const priorAttaches = core.calls.filter((call) => call.method === "terminal.attach").length;
    const stale = viewer(tabId);
    await expect.poll(() => stale.socket.readyState).toBe(WebSocket.CLOSED);
    expect(stale.frames.some((frame) => frame.type === "attached")).toBe(false);
    expect(core.calls.filter((call) => call.method === "terminal.attach")).toHaveLength(priorAttaches);

    expect((await http(`${path}/${id}/selected?tabId=${tabId}`, { method: "DELETE" })).status).toBe(404);
    expect((await http(`${path}/${id}/selected`, { method: "DELETE" })).status).toBe(400);
    expect((await http(`${path}/${id}`, { method: "DELETE" })).status).toBe(404);
    expect(core.calls.some((call) => call.method === "terminal.kill")).toBe(false);
    expect(core.terminals.get(id)?.title).toBe("replacement");

    const fresh = viewer(current.tabId);
    await expect.poll(() => fresh.frames.find((frame) => frame.type === "attached")?.terminalRef).toEqual({ workspaceId, tabId: current.tabId });
  });

  it("attaches the owner to a desktop terminal and streams its output", async () => {
    const { http, base, path, core, mac } = await linkedMac();
    const { id, tabId } = await (await http(path, json({ name: "watch" }))).json() as { id: string; tabId: string };
    const socket = new WebSocket(`ws://${base}/ws/desktop-link/terminal-v2?workspaceId=${desktopLinkWorkspaceId(mac.deviceId)}&tabId=${tabId}`, { headers: ownerHeaders() });
    cleanup.push(() => socket.terminate());
    const frames: Array<Record<string, unknown>> = [];
    socket.on("message", (data) => frames.push(JSON.parse(String(data)) as Record<string, unknown>));
    await expect.poll(() => frames.some((frame) => frame.type === "attached")).toBe(true);
    // Frames carry the desktop's own workspace, so refs from two desktops never collide.
    expect(frames.find((frame) => frame.type === "attached")?.terminalRef).toEqual({ workspaceId: desktopLinkWorkspaceId(mac.deviceId), tabId });
    core.output(id, "hello from the desktop");
    await expect.poll(() => frames.filter((frame) => frame.type === "output").map((frame) => frame.data).join("")).toContain("hello from the desktop");
  });

  it("refuses a viewer naming no desktop, an unlinked desktop, or another person", async () => {
    const { http, base, path, mac } = await linkedMac();
    const { tabId } = await (await http(path, json({}))).json() as { tabId: string };
    const attempts = [
      { query: `tabId=${tabId}`, headers: ownerHeaders() },
      { query: `workspaceId=${desktopLinkWorkspaceId("0".repeat(64))}&tabId=${tabId}`, headers: ownerHeaders() },
      // Herdr's own workspace is not a desktop.
      { query: `workspaceId=tws_00000000000000000000006865726472&tabId=${tabId}`, headers: ownerHeaders() },
      { query: `workspaceId=${desktopLinkWorkspaceId(mac.deviceId)}&tabId=${tabId}`, headers: ownerHeaders("org_member") },
    ];
    for (const attempt of attempts) {
      const socket = new WebSocket(`ws://${base}/ws/desktop-link/terminal-v2?${attempt.query}`, { headers: attempt.headers });
      cleanup.push(() => socket.terminate());
      const frames: Array<Record<string, unknown>> = [];
      socket.on("message", (data) => frames.push(JSON.parse(String(data)) as Record<string, unknown>));
      socket.on("error", () => {});
      await expect.poll(() => socket.readyState === WebSocket.CLOSED).toBe(true);
      expect(frames.some((frame) => frame.type === "attached")).toBe(false);
    }
  });
});

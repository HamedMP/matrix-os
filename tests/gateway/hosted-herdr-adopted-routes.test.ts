import { join } from "node:path";
import { Hono, type Context } from "hono";
import type { UpgradeWebSocket, WSEvents, WSContext } from "hono/ws";
import { describe, expect, it, vi } from "vitest";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader, TerminalWorkspaceSchema, type TerminalWorkspace } from "@matrix-os/contracts";
import { TerminalRuntimeSocketClient, TerminalRuntimeSocketServer } from "@matrix-os/terminal-runtime";
import { PREVIEW_TERMINAL_OWNER_CONTEXT_KEY } from "../../packages/gateway/src/preview-terminal-access.js";
import { createTerminalLiveOwnership } from "../../packages/gateway/src/terminal-live-ownership.js";
import { registerTerminalWebSocketRoutes } from "../../packages/gateway/src/server/terminal-ws-routes.js";
import { createTerminalWorkspaceRoutes, createTerminalWorkspaceProjectAdmission } from "../../packages/gateway/src/shell/workspace-routes.js";
import { createTerminalEventHub } from "../../packages/gateway/src/terminal-agent/events.js";
import { registerTerminalEventWebSocket } from "../../packages/gateway/src/terminal-agent/events-ws.js";
import { parseTerminalTabFacts, TerminalEventsFrameSchema } from "../../packages/ui/src/terminal-agents/events-state.js";
import { hostedHerdrFixture, hostedHerdrFixtureOwner as authority, hostedHerdrFixturePane as pane } from "../helpers/hosted-herdr-fixture.js";

const target = { ownerId: authority.ownerId, machineId: "fixture-machine", runtimeSlot: "primary" };
const headers = { "content-type": "application/json", [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(target) };

describe("mounted hosted Herdr adoption", () => {
  it("adopts, lists and attaches only the original birth, then retires the writer without ending its pane", async () => {
    await hostedHerdrFixture(async ({ root, create, input, calls, changeBirth, changeCore }) => {
      const socketPath = join(root, "matrix", "terminal-runtime.sock");
      const ordinary: TerminalWorkspace[] = [];
      const server = new TerminalRuntimeSocketServer({
        socketPath, runtime: { listWorkspaces: async () => ordinary } as never, hostedHerdr: { authority, adoption: create() },
      });
      await server.start();
      const runtime = new TerminalRuntimeSocketClient({ socketPath });
      const hostedHerdr = { authority, runtimeIdentity: { machineId: target.machineId, runtimeSlot: target.runtimeSlot }, runtime };
      const app = new Hono();
      app.use("*", (c, next) => {
        if (c.req.header("x-preview")) c.set(PREVIEW_TERMINAL_OWNER_CONTEXT_KEY as never, authority.ownerId as never);
        return next();
      });
      const getPrincipal = (c: Context) => ({
        source: "jwt" as const, userId: c.req.header("x-actor") ?? authority.ownerId,
      });
      const getPreviewTerminalOwner = (c: Context) => c.req.header("x-preview") ? authority.ownerId : undefined;
      const terminalRuntimeOwnerIds = [authority.ownerId];
      const hub = createTerminalEventHub({
        runtime, status: { list: async () => new Map() } as never, autoStart: false,
        listAdopted: () => runtime.listAdoptedHerdr(authority),
      });
      let activeEvents: WSEvents | undefined;
      const upgradeWebSocket = ((createEvents: (c: Context) => WSEvents) => (c: Context) => {
        activeEvents = createEvents(c);
        return c.text("upgrade");
      }) as UpgradeWebSocket;
      app.route("/api/terminal", createTerminalWorkspaceRoutes({
        runtime, getPrincipal, getPreviewTerminalOwner, terminalOwnerIds: terminalRuntimeOwnerIds, hostedHerdr,
      }));
      registerTerminalWebSocketRoutes({
        app, upgradeWebSocket, homePath: root, terminalWorkspaceRuntime: runtime, hostedHerdr,
        terminalLiveOwnership: createTerminalLiveOwnership(),
        workspaceSessionRuntimeBridge: { consumeSessionAttachment: vi.fn() } as never,
        terminalRuntimeOwnerIds, chatRepository: null,
        terminalWorkspaceProjectAdmission: createTerminalWorkspaceProjectAdmission({ runtime }),
        getPrincipal, captureTerminalEvent: vi.fn(), logBestEffortFailure: vi.fn(),
        logUnexpectedJsonParseFailure: vi.fn(), logUnexpectedWsSendFailure: vi.fn(),
      });
      registerTerminalEventWebSocket({
        app, upgradeWebSocket, hub, getPrincipal, getPreviewTerminalOwner, terminalOwnerIds: terminalRuntimeOwnerIds,
      });

      const list = async (suffix = "", requestHeaders?: Record<string, string>) =>
        (await app.request(`/api/terminal/workspaces${suffix}`, { headers: requestHeaders })).json();
      const candidates = async () => {
        const response = await app.request("/api/terminal/herdr-import?binding=adopt-v1", { headers });
        expect(response.status).toBe(200);
        return (await response.json()).candidates;
      };
      const requestAdopt = (requestHeaders: Record<string, string>, selected: object = pane) => app.request("/api/terminal/herdr-import/adopt", {
        method: "POST", headers: requestHeaders, body: JSON.stringify(selected),
      });
      const peers: Array<{ finish(): void }> = [];
      const open = async (path: string, requestHeaders?: Record<string, string>) => {
        await app.request(path, { headers: requestHeaders });
        const events = activeEvents!;
        const frames: Array<Record<string, unknown>> = [];
        const close = vi.fn();
        const raw = { bufferedAmount: 0 };
        const peer = { send: (text: string) => frames.push(JSON.parse(text)), close, raw } as unknown as WSContext;
        events.onOpen?.(new Event("open"), peer);
        const finish = () => events.onClose?.(new CloseEvent("close"), peer);
        peers.push({ finish });
        return { frames, close, raw, message: (frame: object) =>
          events.onMessage?.(new MessageEvent("message", { data: JSON.stringify(frame) }), peer) };
      };
      try {
        expect((await requestAdopt({ "content-type": "application/json" })).status).toBe(400);
        expect((await requestAdopt({ ...headers, "x-preview": "1", "x-actor": "outsider" })).status).toBe(404);
        expect(calls).toEqual([]);
        const [candidate] = await candidates();
        expect(candidate).toMatchObject(pane);
        expect(candidate.proof).toMatch(/^[a-f0-9]{64}$/);
        expect(candidate).not.toHaveProperty("coreId");
        changeCore();
        expect((await requestAdopt(headers, { ...pane, proof: candidate.proof })).status).toBe(404);
        const [currentCandidate] = await candidates();
        const response = await requestAdopt(headers, { ...pane, proof: currentCandidate.proof });
        expect(response.status).toBe(201);
        const { ref, incarnation } = await response.json();
        const legacy = await list();
        expect(TerminalWorkspaceSchema.array().parse(legacy.workspaces)).toEqual([]);
        expect((await list("?scopes=herdr", { "x-preview": "1", "x-actor": "outsider" })).workspaces).toEqual([]);
        expect((await list("?scopes=herdr")).workspaces).toEqual([expect.objectContaining({
          scope: "herdr", id: ref.workspaceId, herdrSession: "work", herdrSpace: { id: "workspace_ops", name: null },
          tabs: [expect.objectContaining({ id: ref.tabId, incarnation, herdrTab: { id: "tab_ci", name: null } })],
        })]);

        const events = await open("/ws/terminal/events?scopes=herdr&sidebar=herdr");
        const oldEvents = await open("/ws/terminal/events");
        const previewEvents = await open("/ws/terminal/events?scopes=herdr&sidebar=herdr", { "x-preview": "1", "x-actor": "outsider" });
        await expect.poll(() => JSON.stringify(events.frames)).toContain("Review changes");
        expect(JSON.stringify(events.frames)).toContain('"agent":"codex"');
        expect(JSON.stringify(events.frames)).toContain(incarnation);
        expect(JSON.stringify(events.frames)).not.toContain("OSC prompt");
        const tabPath = `/ws/terminal/tab?workspaceId=${ref.workspaceId}&tabId=${ref.tabId}&client=electron&lease=exclusive`;
        const withheld = await open(tabPath);
        const stale = await open(`${tabPath}&expectedIncarnation=ti_${"0".repeat(32)}`);
        await expect.poll(() => withheld.close.mock.calls.length).toBe(1);
        await expect.poll(() => stale.close.mock.calls.length).toBe(1);
        expect(calls.filter(({ method }) => method === "terminal.attach")).toEqual([]);

        const tab = await open(`${tabPath}&expectedIncarnation=${incarnation}`);
        tab.message({ type: "input", terminalRef: ref, data: "only original" });
        await expect.poll(() => JSON.stringify(tab.frames)).toContain("original pane replay");
        expect(tab.frames[0]).toMatchObject({ type: "attached", incarnation, terminalRef: ref, ownership: "writer" });
        await expect.poll(() => input).toEqual(["only original"]);
        expect(calls.filter(({ method }) => method === "terminal.attach" || method === "terminal.run"))
          .toEqual([{ method: "terminal.attach", terminal: "t1j0" }]);

        oldEvents.raw.bufferedAmount = 2 * 1024 * 1024;
        previewEvents.raw.bufferedAmount = 2 * 1024 * 1024;
        const release = await app.request("/api/terminal/herdr-import/unadopt", {
          method: "POST", headers, body: JSON.stringify({ ref, incarnation }),
        });
        expect(release.status).toBe(204);
        await expect.poll(() => tab.close.mock.calls.length).toBe(1);
        tab.message({ type: "input", terminalRef: ref, data: "retired" });
        expect(input).toEqual(["only original"]);
        await hub.tick();
        await expect.poll(() => JSON.stringify(events.frames)).toContain('"kind":"removed"');
        expect(JSON.stringify([oldEvents.frames, previewEvents.frames])).not.toContain(ref.tabId);
        expect(JSON.stringify([oldEvents.frames, previewEvents.frames])).not.toContain('"type":"missed"');

        changeCore();
        changeBirth();
        const [freshCandidate] = await candidates();
        const readmitted = await requestAdopt(headers, { ...pane, createdAtMs: pane.createdAtMs + 1, proof: freshCandidate.proof });
        expect(readmitted.status).toBe(201);
        const replacement = await readmitted.json();
        expect(replacement).not.toMatchObject({ ref, incarnation });
        await hub.tick();
        await expect.poll(() => JSON.stringify(events.frames)).toContain(replacement.incarnation);

        const workspaceId = `tws_${"1".repeat(32)}`;
        const normalId = `tt_${"2".repeat(32)}`;
        const timestamp = new Date().toISOString();
        ordinary.push({
          id: workspaceId, scope: "main", status: "running", canonicalSize: { cols: 120, rows: 36 },
          revision: 1, createdAt: timestamp, updatedAt: timestamp, tabs: [{
            id: normalId, workspaceId, name: "Ordinary shell", cwd: "", status: "running", accessScope: "owner",
            revision: 1, order: 0, createdAt: timestamp, updatedAt: timestamp,
          }],
        });
        await hub.tick();
        for (const legacyPeer of [oldEvents, previewEvents]) {
          expect(legacyPeer.frames.at(-1)).toMatchObject({ type: "missed" });
          legacyPeer.raw.bufferedAmount = 0;
        }
        await hub.tick();
        for (const legacyPeer of [oldEvents, previewEvents]) {
          const snapshot = TerminalEventsFrameSchema.parse(legacyPeer.frames.at(-1));
          expect(snapshot.type).toBe("snapshot");
          if (snapshot.type === "snapshot") {
            expect(snapshot.tabs.map(parseTerminalTabFacts)).toEqual([
              expect.objectContaining({ ref: { workspaceId, tabId: normalId } }),
            ]);
          }
          expect(JSON.stringify(legacyPeer.frames)).not.toContain(replacement.ref.tabId);
        }
        expect(calls.some(({ method }) => method === "terminal.kill")).toBe(false);
      } finally {
        for (const peer of peers) peer.finish();
        hub.shutdown();
        await server.close();
      }
    });
  });
});

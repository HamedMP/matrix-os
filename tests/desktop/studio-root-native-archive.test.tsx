// @vitest-environment jsdom
import React from "react";
import { webcrypto } from "node:crypto";
import { AttentionItemRefSchema, attentionItemKey } from "@matrix-os/contracts/studio";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerStudioBuiltins, registerStudioInboxSurface, registerStudioSpacePage } from "@matrix-os/ui/studio";
import { DESKTOP_REQUEST_SESSION_HEADER, desktopRequestSessionKey } from "@desktop/shared/request-session";
import { DesktopStudioRoot } from "@desktop/renderer/src/features/studio/DesktopStudioRoot";
import { bindDesktopStudioHost } from "@desktop/renderer/src/features/studio/desktop-studio-host";
import { useDesktopStudioGate } from "@desktop/renderer/src/features/studio/use-desktop-studio-flags";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { invoke } from "@desktop/renderer/src/lib/operator";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { useTabs } from "@desktop/renderer/src/stores/tabs";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(), onEvent: vi.fn(() => () => undefined) }));

const origin = "https://studio-final.fixture.invalid";
const slot = "owned-7";
const computerId = `computer:${slot}`;
const generation = 7;
const sessionKey = desktopRequestSessionKey({ runtimeSlot: slot, authGeneration: generation });
const workspaceId = `tws_${"1".repeat(32)}`;
const terminal = { workspaceId, tabId: `tt_${"2".repeat(32)}`, incarnation: `ti_${"3".repeat(32)}` };
const hiddenTerminal = { ...terminal, tabId: `tt_${"4".repeat(32)}` };

let previousConnection: ReturnType<typeof useConnection.getState>;
let previousSessions: ReturnType<typeof useShellSessions.getState>;
let unbind: () => void;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  previousConnection = useConnection.getState();
  previousSessions = useShellSessions.getState();
  useShellSessions.setState({ sessions: [], loading: false, creating: false, error: null });
  useTabs.setState({ tabs: [], activeTabId: null });
  useDesktopStudioGate.setState({ shell: true });
  vi.mocked(invoke).mockImplementation(async (channel) => {
    if (channel === "local-terminal:watch") return { status: "ready", terminals: [] } as never;
    return { value: null } as never;
  });
  registerStudioBuiltins();
  const unregisterSpace = registerStudioSpacePage();
  const unregisterInbox = registerStudioInboxSurface();
  const unbindHost = bindDesktopStudioHost();
  unbind = () => { unbindHost(); unregisterInbox(); unregisterSpace(); };
});

afterEach(() => {
  cleanup();
  unbind();
  useDesktopStudioGate.setState({ shell: null });
  useConnection.setState(previousConnection);
  useShellSessions.setState(previousSessions);
  vi.unstubAllGlobals();
});

interface Request {
  method: string;
  url: URL;
  body: unknown;
  session: string | null;
}

function connect(resolve: (request: Request) => Response | undefined | Promise<Response | undefined>) {
  const requests: Request[] = [];
  const api = createApiClient({ baseUrl: origin, getRuntimeSlot: () => useConnection.getState().runtimeSlot,
    async fetchFn(url, init) {
      const request = { method: init?.method ?? "GET", url: new URL(url),
        body: typeof init?.body === "string" ? JSON.parse(init.body) as unknown : undefined,
        session: new Headers(init?.headers).get(DESKTOP_REQUEST_SESSION_HEADER) };
      requests.push(request);
      const resolved = await resolve(request);
      if (resolved) return resolved;
      if (request.url.pathname === "/api/system/info") return Response.json({ runtime: { machineId: "fixture-machine", runtimeSlot: slot } });
      if (request.url.pathname === "/api/terminal/workspaces") return Response.json({ workspaces: [] });
      if (request.url.pathname === "/api/workspace/projects") return Response.json({ projects: [] });
      return Response.json({ error: "Not found" }, { status: 404 });
    },
  });
  useConnection.setState({ status: "signed-in", userId: "user_main_fixture", handle: "fixture", platformHost: origin,
    authGeneration: generation, runtimeSlot: slot, api });
  return requests;
}

const activeTab = () => useTabs.getState().tabs.find(({ id }) => id === useTabs.getState().activeTabId);

function terminalRow({ tabId, incarnation }: typeof terminal, name: string) {
  return { id: tabId, incarnation, name, cwd: "projects/current", status: "running", revision: 1,
    agent: { providerId: "codex" } };
}

const activityAt = new Date(Date.now() - 10 * 60_000).toISOString();

it("opens the bound owner’s mixed Archive in the registered Inbox", async () => {
  const {
    createStudioSpacesFixtureApp, studioSpacesFixtureToken, STUDIO_SPACES_FIXTURE_ORIGIN,
  } = await import("../platform/studio-spaces-fixture.js");
  const { createTestPlatformDb, destroyTestPlatformDb } = await import("../platform/platform-db-test-helper.js");
  const { JWT_SECRET } = await import("../platform/proxy-routing-test-utils.js");
  vi.stubGlobal("Uint8Array", new TextEncoder().encode("").constructor);
  vi.stubGlobal("crypto", webcrypto);
  vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
  const { db } = await createTestPlatformDb({ serializeTransactions: true });
  try {
    const owner = "user_main_fixture";
    const app = createStudioSpacesFixtureApp(db);
    const token = await studioSpacesFixtureToken(owner, slot);
    const invokePlatform = (pathname: string, body: unknown) =>
      app.request(STUDIO_SPACES_FIXTURE_ORIGIN + pathname, {
        method: "POST", body: JSON.stringify(body),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", host: "app.matrix-os.com" },
      });
    const archiveItems = [
      { kind: "terminal", computerId, ...hiddenTerminal },
      { kind: "chat", computerId, chatId: "archived-chat-one" },
      { kind: "agent", computerId, nodeId: "archived-agent" },
      { kind: "chat", computerId, chatId: "archived-chat-two" },
    ];
    for (const item of archiveItems) {
      expect((await invokePlatform("/api/v1/studio.attention.set", { item, action: { type: "archive" } })).status).toBe(200);
    }
    const legacy = AttentionItemRefSchema.parse({ kind: "native-terminal", computerId: "local", address: "t9" });
    await db.executor.insertInto("studio_attention_items").values({
      owner, item_key: attentionItemKey(legacy), item: JSON.stringify(legacy), archived_at: new Date(activityAt),
      revision: 1, updated_at: new Date(activityAt), scopes: ["computer:local"], snoozed_at: null,
      snoozed_until: null, snooze_until_reply: false, settled_at: null, settle_reason: null,
    }).execute();
    const counts = await invokePlatform("/api/v1/studio.attention.counts", {});
    await expect(counts.json()).resolves.toMatchObject({ ok: true, result: { archivedTotal: 4 } });
    const history = await invokePlatform("/api/v1/studio.attention.list", { shelf: "archived", limit: 30 });
    const { result } = await history.json();
    expect(result.states.map(({ item }: { item: unknown }) => item)).toEqual(expect.arrayContaining(archiveItems));
    expect(result.states).toHaveLength(4);

    const requests = connect(({ url, body, session }) => {
      if (url.pathname.startsWith("/api/v1/studio.attention.") || url.pathname.startsWith("/api/v1/studio.spaces.")) {
        return session === sessionKey ? invokePlatform(url.pathname, body) : Response.json({}, { status: 401 });
      }
      if (url.pathname === "/api/terminal/workspaces") return Response.json({ workspaces: [{ id: workspaceId, revision: 1,
        tabs: [{ ...terminalRow(terminal, "Ready for review"), visualStatus: "finished", updatedAt: activityAt }] }] });
      return undefined;
    });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);
    const archive = await screen.findByRole("treeitem", { name: "Archive, 4" });
    fireEvent.click(archive);
    expect(activeTab()?.studioRef).toMatchObject({ kind: "builtin", path: "__inbox__" });
    expect(await screen.findByRole("tab", { name: /Archive/ })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(requests.find(({ url, body }) => url.pathname === "/api/v1/studio.attention.list"
      && body && typeof body === "object" && "shelf" in body && body.shelf === "archived")).toMatchObject({ session: sessionKey }));
    const list = within(await screen.findByRole("list", { name: "Archive" }));
    expect(list.getAllByRole("listitem")).toHaveLength(4);
    expect(list.getAllByText("Archived chat")).toHaveLength(2);
    expect(list.getByText("Archived terminal")).toBeVisible();
    expect(list.getByText("Archived agent")).toBeVisible();
    expect(screen.getByRole("treeitem", { name: "Archive, 4" })).toHaveAttribute("aria-selected", "true");
    expect(requests.some(({ url }) => url.pathname === "/api/v1/studio.attention.set")).toBe(false);
  } finally {
    cleanup();
    await destroyTestPlatformDb(db);
    vi.unstubAllEnvs();
  }
}, 20_000);

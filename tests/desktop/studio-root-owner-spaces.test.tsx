// @vitest-environment jsdom
import React from "react";
import { webcrypto } from "node:crypto";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerStudioBuiltins, registerStudioSpacePage } from "@matrix-os/ui/studio";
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
  useShellSessions.setState({ sessions: [], loading: false, creating: false, error: null, catalogAuthority: undefined });
  useTabs.setState({ tabs: [], activeTabId: null });
  useDesktopStudioGate.setState({ shell: true });
  vi.mocked(invoke).mockImplementation(async (channel) => {
    if (channel === "local-terminal:watch") return { status: "ready", terminals: [] } as never;
    return { value: null } as never;
  });
  registerStudioBuiltins();
  const unregisterSpace = registerStudioSpacePage();
  const unbindHost = bindDesktopStudioHost();
  unbind = () => { unbindHost(); unregisterSpace(); };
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

it("uses owner membership, pins the same Space revision, and opens a page only on explicit action", async () => {
  const {
    createStudioSpacesFixtureApp, seedStudioSpace, seedStudioSpaceMembership, studioSpacesFixtureToken,
    STUDIO_SPACES_FIXTURE_ORIGIN,
  } = await import("../platform/studio-spaces-fixture.js");
  const { createTestPlatformDb, destroyTestPlatformDb } = await import("../platform/platform-db-test-helper.js");
  const { JWT_SECRET } = await import("../platform/proxy-routing-test-utils.js");
  const id = "fe34e9de-c642-4d97-a30b-12075d85f104";
  const name = "V1 owner release Space";
  const member = { kind: "terminal", computer: { kind: "runtime", runtimeSlot: slot }, ...terminal };
  vi.stubGlobal("Uint8Array", new TextEncoder().encode("").constructor);
  vi.stubGlobal("crypto", webcrypto);
  vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
  const { db } = await createTestPlatformDb({ serializeTransactions: true });
  try {
    const app = createStudioSpacesFixtureApp(db);
    const token = await studioSpacesFixtureToken("user_main_fixture", slot);
    await seedStudioSpace(db, "user_main_fixture", id, name);
    await seedStudioSpaceMembership(db, "user_main_fixture", id, member, true);
    await seedStudioSpaceMembership(db, "user_main_fixture", id,
      { ...member, tabId: hiddenTerminal.tabId, incarnation: `ti_${"5".repeat(32)}` }, true);
    await seedStudioSpace(db, "user_other_fixture", "c0201ba3-7ac7-498f-b116-fcb378dd1e6e", "Other owner's Space");
    const requests = connect(({ url, body, session, method }) => {
      if (url.pathname.startsWith("/api/v1/studio.spaces.")) return session !== sessionKey
        ? Response.json({ error: "Session changed" }, { status: 401 })
        : app.request(STUDIO_SPACES_FIXTURE_ORIGIN + url.pathname + url.search, { method, body: JSON.stringify(body),
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json", host: "app.matrix-os.com" } });
      if (url.pathname === "/api/terminal/workspaces") return Response.json({ workspaces: [{ id: workspaceId, revision: 1,
        tabs: [terminalRow(terminal, "Exact Space member"), terminalRow(hiddenTerminal, "Other terminal")] }] });
      return undefined;
    });
    render(<DesktopStudioRoot onViewChange={vi.fn()} />);

    const row = await screen.findByRole("button", { name, exact: true });
    expect(screen.queryByRole("button", { name: "Other owner's Space", exact: true })).toBeNull();
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-pressed", "true");
    expect(useTabs.getState().tabs).toHaveLength(0);
    await waitFor(() => expect(requests.find(({ url }) => url.pathname === "/api/v1/studio.spaces.list")).toMatchObject({ session: sessionKey, body: {} }));
    await waitFor(() => expect(requests.filter(({ url }) => url.pathname === "/api/v1/studio.spaces.members")).toContainEqual(
      expect.objectContaining({ session: sessionKey, body: { items: expect.arrayContaining([member]) } })));
    expect(await screen.findByRole("treeitem", { name: /^Exact Space member/ })).toBeVisible();
    expect(screen.queryByRole("treeitem", { name: /^Other terminal/ })).toBeNull();
    const pin = screen.getByRole("button", { name: `Pin ${name}`, exact: true });
    pin.focus();
    expect(pin).toHaveFocus();
    fireEvent.click(pin);
    await waitFor(() => expect(requests.filter(({ url }) => url.pathname === "/api/v1/studio.spaces.update")).toEqual([
      expect.objectContaining({ session: sessionKey, body: { id, baseRevision: 1, pinned: true } }),
    ]));
    expect(requests.some(({ url }) => url.pathname === "/api/v1/studio.ui.patch")).toBe(false);
    const pinned = within(await screen.findByRole("region", { name: "Pinned" }));
    expect(pinned.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(pinned.getByRole("button", { name: `Open ${name} in tab`, exact: true }));
    expect(await screen.findByRole("heading", { name, level: 1 })).toBeVisible();
    expect(activeTab()?.studioRef).toMatchObject({ path: "__space__", params: { space: "user-fe34e9de-c642-4d97-a30b-12075d85f104-3824e459520442bd" } });
    const persisted = await app.request(`${STUDIO_SPACES_FIXTURE_ORIGIN}/api/v1/studio.spaces.list`, {
      method: "POST", body: "{}", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", host: "app.matrix-os.com" },
    });
    await expect(persisted.json()).resolves.toMatchObject({ ok: true, result: { spaces: [{ id, revision: 2, pinned: true }] } });
  } finally {
    cleanup();
    await destroyTestPlatformDb(db);
    vi.unstubAllEnvs();
  }
}, 20_000);

// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getGatewayUrl } from "../../shell/src/lib/gateway";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager";
import "../../shell/src/components/studio/studio-registrations";
import { WebViewHost } from "../../shell/src/components/studio/WebViewHost";
import { createTestPlatformDb, destroyTestPlatformDb } from "../platform/platform-db-test-helper";
import { createStudioSpacesFixtureApp, STUDIO_SPACES_FIXTURE_ORIGIN, studioSpacesFixtureToken } from "../platform/studio-spaces-fixture";
import { JWT_SECRET } from "../platform/proxy-routing-test-utils";

const clerk = vi.hoisted(() => ({ user: null as { id: string } | null, session: null as { id: string; getToken(): Promise<string> } | null }));
vi.mock("@clerk/nextjs", () => ({ useClerk: () => clerk }));
vi.mock("@/components/Desktop", () => ({ Desktop: () => null }));
vi.mock("@/components/Settings", () => ({ Settings: () => null }));
vi.mock("@/components/AppViewer", () => ({ AppViewer: () => null }));
vi.mock("@/components/terminal/TerminalApp", () => ({ TerminalApp: () => null }));
vi.mock("@/components/file-browser/FileBrowser", () => ({ FileBrowser: () => null }));
vi.mock("@/components/preview-window/PreviewWindow", () => ({ PreviewWindow: () => null }));
vi.mock("@/components/system-activity/ActivityMonitorApp", () => ({ ActivityMonitorApp: () => null }));
vi.mock("@/components/studio/WebChatSurface", () => ({ WebChatSurface: () => null }));
vi.mock("@/components/studio/use-web-studio-startup", () => ({ useWebStudioStartup: () => undefined }));
vi.mock("@/components/studio/use-shell-studio-flags", async (original) => ({
  ...await original<typeof import("@/components/studio/use-shell-studio-flags")>(),
  useShellStudioFlags: () => ({ shell: true }),
  useShellFlagLookup: () => () => false,
}));
vi.mock("@/lib/posthog-client", () => ({ getShellFeatureFlagSource: () => undefined }));

const firstOwner = "user_web_attention_first";
const secondOwner = "user_web_attention_second";
const computerId = "computer:primary";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "studio_v2,studio_v2_shell");
  vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Uint8Array", new TextEncoder().encode("").constructor);
  window.history.replaceState(null, "", "/");
  useWindowManager.setState({ windows: [], focusedWindowId: null });
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); clerk.user = null; clerk.session = null; });

it("opens mixed Archive in Web Studio and discards a held list when the owner session changes", async () => {
  const { db } = await createTestPlatformDb({ serializeTransactions: true });
  const held = Promise.withResolvers<void>();
  let originalList: AbortSignal | null | undefined;
  try {
    const app = createStudioSpacesFixtureApp(db);
    const firstToken = await studioSpacesFixtureToken(firstOwner);
    const secondToken = await studioSpacesFixtureToken(secondOwner);
    for (const [token, item] of [
      [firstToken, { kind: "chat", computerId, chatId: "archived-chat" }],
      [firstToken, { kind: "terminal", computerId, workspaceId: `tws_${"1".repeat(32)}`,
        tabId: `tt_${"2".repeat(32)}`, incarnation: `ti_${"3".repeat(32)}` }],
      [secondToken, { kind: "agent", computerId, nodeId: "replacement-archive" }],
    ]) expect((await app.request(`${STUDIO_SPACES_FIXTURE_ORIGIN}/api/v1/studio.attention.set`, {
      method: "POST", body: JSON.stringify({ item, action: { type: "archive" } }),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", host: "app.matrix-os.com" },
    })).status).toBe(200);
    const captured: { path: string; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/api/system/info")) return Response.json({ runtime: { handle: "space-test", runtimeSlot: "primary", machineId: "fixture-main" } });
      if (!path.startsWith("/api/v1/studio.attention.")) return Response.json([]);
      captured.push({ path, init });
      const headers = new Headers(init?.headers);
      headers.set("Host", "app.matrix-os.com");
      const response = await app.request(`${STUDIO_SPACES_FIXTURE_ORIGIN}${path}`, { ...init, headers });
      if (path.endsWith(".list") && headers.get("authorization") === `Bearer ${firstToken}`) {
        originalList = init?.signal;
        await held.promise;
      }
      return response;
    }));
    clerk.user = { id: firstOwner };
    clerk.session = { id: "first-session", getToken: async () => firstToken };
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (ownerId: string, sessionId: string) => <QueryClientProvider client={queries}>
      <WebViewHost computerOwnerId={ownerId} sessionId={sessionId} computerGatewayUrl={getGatewayUrl()} />
    </QueryClientProvider>;
    const { rerender } = render(view(firstOwner, "first-session"));
    fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
    fireEvent.click(await screen.findByRole("treeitem", { name: "Archive, 2" }));
    expect(useWindowManager.getState().windows[0]?.studioBuiltinRef).toEqual({ kind: "builtin", computerId: "local", path: "__inbox__" });
    expect(await screen.findByRole("tab", { name: "Archive", selected: true })).toBeVisible();
    await waitFor(() => expect(originalList).toBeDefined());
    clerk.user = { id: secondOwner };
    clerk.session = { id: "second-session", getToken: async () => secondToken };
    rerender(view(secondOwner, "second-session"));
    expect(screen.queryByTestId("web-studio")).toBeNull();
    expect(screen.queryByRole("list", { name: "Archive" })).toBeNull();
    fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
    expect(await screen.findByRole("treeitem", { name: "Archive, 1" })).toBeVisible();
    const history = within(await screen.findByRole("list", { name: "Archive" }));
    expect(history.getByText("Archived agent")).toBeVisible();
    expect(originalList?.aborted).toBe(true);
    await act(async () => held.resolve());
    expect(history.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.queryByText("Archived chat")).toBeNull();
    expect(screen.queryByText("Archived terminal")).toBeNull();
    expect(captured.map(({ path }) => path).every((path) => path.endsWith(".counts") || path.endsWith(".list"))).toBe(true);
    expect(captured.every(({ init }) => init?.credentials === "omit" && init?.method === "POST")).toBe(true);
  } finally { held.resolve(); cleanup(); await destroyTestPlatformDb(db); }
}, 30_000);

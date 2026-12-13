// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerStudioSpacePage, studioScopeToken } from "@matrix-os/ui/studio";
import type { ChatState } from "../../shell/src/hooks/useChatState";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager";
import { useWebStudioShell } from "../../shell/src/stores/studio/studio-shell";
import { getGatewayUrl } from "../../shell/src/lib/gateway";
import { WebViewHost } from "../../shell/src/components/studio/WebViewHost";
import { createTestPlatformDb, destroyTestPlatformDb } from "../platform/platform-db-test-helper";
import { createStudioSpacesFixtureApp, seedStudioSpace, seedStudioSpaceMembership, studioSpacesFixtureToken, STUDIO_SPACES_FIXTURE_ORIGIN } from "../platform/studio-spaces-fixture";
import { JWT_SECRET } from "../platform/proxy-routing-test-utils";

const clerk = vi.hoisted(() => ({ user: null as { id: string } | null, session: null as { id: string; getToken(): Promise<string> } | null }));
vi.mock("@clerk/nextjs", () => ({ useClerk: () => clerk }));
vi.mock("@/components/Desktop", () => ({ Desktop: () => <div data-testid="web-desktop" /> }));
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

const owner = "user_web_space";
const id = "fe34e9de-c642-4d97-a30b-12075d85f104";
const name = "Private Web release";
const computer = { kind: "runtime", runtimeSlot: "review" };

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "studio_v2,studio_v2_shell");
  vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Uint8Array", new TextEncoder().encode("").constructor);
  window.history.replaceState(null, "", "/vm/space-test?runtime=review");
  useWebStudioShell.setState({ active: true, lastNonStudioView: "desktop" });
  useWindowManager.setState({ windows: [], focusedWindowId: null });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  clerk.user = null;
  clerk.session = null;
  window.history.replaceState(null, "", "/");
});

it.each(["ready", "refused", "ordinary document", "confirmed empty"] as const)("shows the exact owner Space member state for %s", async (scenario) => {
  const { db } = await createTestPlatformDb({ serializeTransactions: true });
  const unregister = registerStudioSpacePage();
  try {
    await seedStudioSpace(db, owner, id, name);
    if (scenario !== "confirmed empty") {
      await seedStudioSpaceMembership(db, owner, id, { kind: "chat", computer, chatId: "release" }, true);
    }
    if (scenario === "ordinary document") window.history.replaceState(null, "", "/");
    await seedStudioSpaceMembership(db, owner, id, { kind: "chat", computer: { ...computer, runtimeSlot: "primary" }, chatId: "unrelated" }, true);
    const token = await studioSpacesFixtureToken(owner, "review");
    const app = createStudioSpacesFixtureApp(db);
    clerk.user = { id: owner };
    clerk.session = { id: "space-session", getToken: async () => token };
    const calls: { path: string; body: unknown }[] = [];
    let releaseMembers!: () => void;
    const heldMembers = new Promise<void>((resolve) => { releaseMembers = resolve; });
    let refused = false;
    const retryMembers = Promise.withResolvers<void>();
    vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/api/system/info")) return Response.json({ runtime: { handle: "space-test", runtimeSlot: "review", machineId: "machine-review" } });
      if (path.startsWith("/api/v1/studio.spaces.")) {
        calls.push({ path, body: JSON.parse(String(init?.body)) });
        if (path === "/api/v1/studio.spaces.members" && scenario === "refused") {
          if (!refused) {
            refused = true;
            await heldMembers;
            return Response.json({ ok: false, error: { code: "forbidden" } }, { status: 403 });
          }
          await retryMembers.promise;
        }
        const headers = new Headers(init?.headers);
        headers.set("Host", "app.matrix-os.com");
        return app.request(`${STUDIO_SPACES_FIXTURE_ORIGIN}${path}`, { ...init, headers });
      }
      return Response.json([]);
    }));
    const switchConversation = vi.fn();
    const chat = {
      connected: true, gatewayUrl: getGatewayUrl(), navigationFresh: true, isCurrentAuthority: () => true,
      switchConversation, conversations: [
        { id: "release", preview: "Release summary", updatedAt: 2, canonicalRecord: { chat: { id: "release" } } },
        { id: "unrelated", preview: "Unrelated chat", updatedAt: 1, canonicalRecord: { chat: { id: "unrelated" } } },
      ],
    } as unknown as ChatState;
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queries}><WebViewHost computerOwnerId={owner} sessionId="space-session" computerGatewayUrl={getGatewayUrl()} chat={chat} /></QueryClientProvider>);
    expect(screen.getByTestId("web-studio")).toBeVisible();
    fireEvent.click(await screen.findByRole("button", { name }));
    expect(useWindowManager.getState().windows).toHaveLength(0);
    if (scenario !== "ready") {
      expect(screen.getByRole("button", { name: `Pin ${name}` })).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: `Open ${name} in tab` }));
      try {
        const heading = await screen.findByRole("heading", { level: 1, name });
        expect(heading).toBeVisible();
        const page = within(heading.parentElement!);
        if (scenario === "refused") {
          expect(await page.findByText("Loading space items")).toBeVisible();
          expect(page.queryByText("Nothing live in this space.")).toBeNull();
          releaseMembers();
          expect(await page.findByText("Space items unavailable")).toBeVisible();
          const retry = page.getByRole("button", { name: "Retry space items" });
          retry.focus();
          fireEvent.click(retry);
          expect(await page.findByText("Loading space items")).toBeVisible();
          const itemsHeading = page.getByRole("heading", { name: "Items" });
          expect(itemsHeading).toHaveFocus();
          retryMembers.resolve();
          expect(await page.findByRole("button", { name: "Open Release summary" })).toBeVisible();
          expect(itemsHeading).toHaveFocus();
          expect(calls.filter(({ path }) => path.endsWith(".members"))).toHaveLength(2);
        } else if (scenario === "ordinary document") {
          expect(await page.findByText("Space items unavailable")).toBeVisible();
          expect(page.queryByText("Nothing live in this space.")).toBeNull();
          expect(page.queryByRole("button", { name: "Retry space items" })).toBeNull();
          expect(calls.some(({ path }) => path.endsWith(".members"))).toBe(false);
        } else {
          expect(await page.findByText("Nothing live in this space.")).toBeVisible();
          expect(calls.some(({ path }) => path.endsWith(".members"))).toBe(true);
        }
        expect(switchConversation).not.toHaveBeenCalled();
      } finally { releaseMembers(); retryMembers.resolve(); }
      return;
    }
    await waitFor(() => expect(screen.getByRole("treeitem", { name: /Release summary/ })).toBeVisible());
    expect(screen.queryByRole("treeitem", { name: /Unrelated chat/ })).toBeNull();
    expect(calls).toContainEqual({ path: "/api/v1/studio.spaces.members", body: { items: [
      { kind: "chat", computer, chatId: "release" }, { kind: "chat", computer, chatId: "unrelated" },
    ] } });
    fireEvent.click(screen.getByRole("button", { name: `Pin ${name}` }));
    const pinned = await screen.findByRole("region", { name: "Pinned" });
    expect(calls).toContainEqual({ path: "/api/v1/studio.spaces.update", body: { id, baseRevision: 1, pinned: true } });
    expect(within(pinned).getByRole("button", { name })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(pinned).getByRole("button", { name: `Open ${name} in tab` }));
    expect(useWindowManager.getState().windows[0]?.studioBuiltinRef).toEqual({ kind: "builtin", computerId: "local", path: "__space__", params: { space: studioScopeToken(`user:${id}`) } });
    expect(await screen.findByRole("heading", { level: 1, name })).toBeVisible();
    const tab = screen.getByRole("tab", { name: new RegExp(name) });
    const blockedTab = screen.getByTitle(`${name} · Main`);
    expect(tab.closest(".ph-no-capture")).toBe(blockedTab);
    expect(screen.getByRole("button", { name: `Close ${name}` }).closest(".ph-no-capture")).toBe(blockedTab);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), { target: { value: "does not match" } });
    expect(screen.queryByRole("treeitem", { name: /Release summary/ })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Open Release summary" }));
    expect(switchConversation).toHaveBeenCalledExactlyOnceWith("release");
  } finally {
    cleanup();
    unregister();
    await destroyTestPlatformDb(db);
  }
}, 30_000);

it("discards a held owner catalog reply after the Web session changes", async () => {
  const { db } = await createTestPlatformDb({ serializeTransactions: true });
  const otherOwner = "user_web_space_replacement";
  const otherId = "c0201ba3-7ac7-498f-b116-fcb378dd1e6e";
  const replacementName = "Replacement account Space";
  let release!: () => void;
  const heldReply = new Promise<void>((done) => { release = done; });
  let capturedSignal: AbortSignal | undefined | null;
  let retiredReply: Promise<Response> | undefined;
  try {
    await seedStudioSpace(db, owner, id, name);
    await seedStudioSpace(db, otherOwner, otherId, replacementName);
    const oldToken = await studioSpacesFixtureToken(owner, "review");
    const newToken = await studioSpacesFixtureToken(otherOwner, "review");
    const app = createStudioSpacesFixtureApp(db);
    clerk.user = { id: owner };
    clerk.session = { id: "old-session", getToken: async () => oldToken };
    vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/api/system/info")) return Response.json({ runtime: { handle: "space-test", runtimeSlot: "review", machineId: "machine-review" } });
      if (path !== "/api/v1/studio.spaces.list") return Response.json([]);
      const headers = new Headers(init?.headers);
      headers.set("Host", "app.matrix-os.com");
      const response = await app.request(`${STUDIO_SPACES_FIXTURE_ORIGIN}${path}`, { ...init, headers });
      if (headers.get("authorization") === `Bearer ${oldToken}`) {
        capturedSignal = init?.signal;
        retiredReply = heldReply.then(() => response);
        return retiredReply;
      }
      return response;
    }));
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const host = (ownerId: string, sessionId: string) => <QueryClientProvider client={queries}>
      <WebViewHost computerOwnerId={ownerId} sessionId={sessionId} computerGatewayUrl={getGatewayUrl()} />
    </QueryClientProvider>;
    const { rerender } = render(host(owner, "old-session"));
    await waitFor(() => expect(capturedSignal).toBeDefined());
    clerk.user = { id: otherOwner };
    clerk.session = { id: "new-session", getToken: async () => newToken };
    rerender(host(otherOwner, "new-session"));
    await screen.findByRole("button", { name: replacementName });
    expect(capturedSignal?.aborted).toBe(true);
    release();
    await retiredReply;
    expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByRole("button", { name: replacementName })).toBeVisible();
  } finally {
    release();
    cleanup();
    await destroyTestPlatformDb(db);
  }
}, 30_000);

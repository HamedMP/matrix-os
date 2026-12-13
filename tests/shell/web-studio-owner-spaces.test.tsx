// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader, parseChatExpectedTargetHeader } from "@matrix-os/contracts";
import { Hono } from "hono";
import { sql } from "kysely";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerStudioSpacePage, studioScopeToken } from "@matrix-os/ui/studio";
import type { ChatState } from "../../shell/src/hooks/useChatState";
import { useCanonicalChatState } from "../../shell/src/hooks/useCanonicalChatState";
import { resetWindowManagerLayoutPersistenceForTests, useWindowManager } from "../../shell/src/hooks/useWindowManager";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode";
import { getGatewayUrl } from "../../shell/src/lib/gateway";
import { WebViewHost } from "../../shell/src/components/studio/WebViewHost";
import { createTestPlatformDb, destroyTestPlatformDb } from "../platform/platform-db-test-helper";
import { createStudioSpacesFixtureApp, seedStudioSpace, seedStudioSpaceMembership, studioSpacesFixtureToken, STUDIO_SPACES_FIXTURE_ORIGIN } from "../platform/studio-spaces-fixture";
import { JWT_SECRET } from "../platform/proxy-routing-test-utils";
import { createCollaborationTestDatabase } from "../gateway/collaboration-test-support";
import { createCanonicalChatRoutes } from "../../packages/gateway/src/chat/routes";
import { createChatNavigationRepository } from "../../packages/gateway/src/chat/navigation-repository";
import { ChatRepository } from "../../packages/gateway/src/chat/repository";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service";
import { markAuthContextReady, requireRequestPrincipal, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal";

const clerk = vi.hoisted(() => ({ user: null as { id: string } | null, session: null as { id: string; getToken(): Promise<string> } | null }));
vi.mock("@clerk/nextjs", () => ({ useClerk: () => clerk }));
vi.mock("@/components/Desktop", () => ({ Desktop: () => <div data-testid="web-desktop" /> }));
vi.mock("@/components/Settings", () => ({ Settings: () => null }));
vi.mock("@/components/AppViewer", () => ({ AppViewer: () => null }));
vi.mock("@/components/terminal/TerminalApp", () => ({ TerminalApp: () => null }));
vi.mock("@/components/file-browser/FileBrowser", () => ({ FileBrowser: () => null }));
vi.mock("@/components/preview-window/PreviewWindow", () => ({ PreviewWindow: () => null }));
vi.mock("@/components/system-activity/ActivityMonitorApp", () => ({ ActivityMonitorApp: () => null }));
vi.mock("@/components/ChatApp", () => ({ ChatApp: () => <div data-testid="ambient-chat" /> }));
vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ connected: true }) }));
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
const otherSpaceId = "a0c1a616-f3f8-45b0-a32e-7b6fc777fc89";
const computer = { kind: "runtime", runtimeSlot: "review" };
const releaseChatId = "chat_release";
const unrelatedChatId = "chat_unrelated";
const machineId = "machine-review";
const computerLabel = "Preview Computer";
const gatewayPrefix = "/vm/space-test/~runtime/review";
const expectedChatTarget = { ownerId: owner, machineId, runtimeSlot: "review" };

async function createSpaceChatGateway(token: string) {
  const fixture = await createCollaborationTestDatabase();
  try {
    const repository = new ChatRepository(fixture.db);
    await repository.bootstrap();
    await sql`CREATE TABLE bot_chat_bindings (owner_id TEXT NOT NULL, bot_id TEXT NOT NULL, chat_id TEXT NOT NULL,
      kind TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), removed_at TIMESTAMPTZ)`.execute(fixture.db);
    const principal = { type: "personal" as const, ownerId: owner };
    await repository.create(principal, { id: releaseChatId, clientRequestId: "req_release", title: "Release summary" });
    await repository.create(principal, { id: unrelatedChatId, clientRequestId: "req_unrelated", title: "Unrelated chat" });
    const navigation = createChatNavigationRepository(fixture.db);
    const service = createCanonicalChatService(repository, { navigation });
    const gateway = new Hono().use("*", (context, next) => {
      if (context.req.header("authorization") !== `Bearer ${token}`) return context.body(null, 401);
      markAuthContextReady(context);
      setPlatformVerifiedPrincipal(context, owner);
      return next();
    });
    gateway.route("/", createCanonicalChatRoutes({ service, getPrincipal: requireRequestPrincipal, runtimeOwnerId: owner }));
    return { gateway, destroy: fixture.destroy };
  } catch (error: unknown) {
    await fixture.destroy();
    throw error;
  }
}

beforeEach(() => {
  resetWindowManagerLayoutPersistenceForTests();
  vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "studio_v2,studio_v2_shell");
  vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Uint8Array", new TextEncoder().encode("").constructor);
  window.history.replaceState(null, "", "/vm/space-test?runtime=review");
  useDesktopMode.setState({ mode: "desktop" });
  useWindowManager.setState({ windows: [], focusedWindowId: null });
});

afterEach(() => {
  cleanup();
  resetWindowManagerLayoutPersistenceForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  clerk.user = null;
  clerk.session = null;
  window.history.replaceState(null, "", "/");
});

it.each(["ready", "refused", "ordinary document", "confirmed empty", "retired membership", "admitted Open", "ordinary admitted Open", "real bound transcript", "real retired Chat admission", "ready reader refused", "initial reader refused", "refused Open", "retired Open", "retired Space token"] as const)("shows the exact owner Space member state for %s", async (scenario) => {
  const { db } = await createTestPlatformDb({ serializeTransactions: true });
  const unregister = registerStudioSpacePage();
  const admission = Promise.withResolvers<boolean>();
  const heldMembership = Promise.withResolvers<void>();
  const detailWaiting = Promise.withResolvers<number>();
  const releaseDetail = Promise.withResolvers<void>();
  let activeMachineId = machineId;
  let chatGateway: ReturnType<typeof createSpaceChatGateway> | undefined;
  try {
    vi.stubEnv("MATRIX_MACHINE_ID", machineId);
    vi.stubEnv("MATRIX_RUNTIME_SLOT", "review");
    await seedStudioSpace(db, owner, id, name);
    if (scenario !== "confirmed empty") {
      await seedStudioSpaceMembership(db, owner, id, { kind: "chat", computer, chatId: releaseChatId }, true);
    }
    if (scenario === "ordinary document" || scenario === "ordinary admitted Open") window.history.replaceState(null, "", "/");
    if (scenario === "retired Space token") await seedStudioSpace(db, owner, otherSpaceId, "Another Space");
    await seedStudioSpaceMembership(db, owner, id, { kind: "chat", computer: { ...computer, runtimeSlot: "primary" }, chatId: unrelatedChatId }, true);
    const token = await studioSpacesFixtureToken(owner, "review");
    if (scenario !== "ordinary document") {
      chatGateway = createSpaceChatGateway(token);
      await chatGateway;
    }
    const app = createStudioSpacesFixtureApp(db);
    clerk.user = { id: owner };
    clerk.session = { id: "space-session", getToken: async () => token };
    const calls: { path: string; body: unknown }[] = [];
    const chatReads: { path: string; target: ReturnType<typeof parseChatExpectedTargetHeader>; credentials?: RequestCredentials }[] = [];
    const refusedReads: { path: string; status: number }[] = [];
    let refuseTargetOnce = scenario === "ready reader refused" || scenario === "initial reader refused";
    let releaseMembers!: () => void;
    const heldMembers = new Promise<void>((resolve) => { releaseMembers = resolve; });
    let refused = false;
    const retryMembers = Promise.withResolvers<void>();
    vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/api/system/info")) return Response.json({ runtime: {
        handle: "space-test", runtimeSlot: "review", machineId: scenario === "ordinary document" ? null : activeMachineId,
      } });
      const url = new URL(path, window.location.origin);
      if (url.pathname === "/api/auth/computers") return Response.json({
        items: [{ handle: "space-test", runtimeSlot: "review", kind: "preview", label: computerLabel,
          gatewayPath: "/vm/space-test?runtime=review", availability: "available", capabilities: [] }],
        hasMore: false, limit: 20, selectedSlot: "review",
      });
      if (url.pathname === `${gatewayPrefix}/api/chats/events`) return new Response(null, { status: 503 });
      if (url.pathname === `${gatewayPrefix}/api/chat-navigation` || url.pathname.startsWith(`${gatewayPrefix}/api/chats/`)) {
        if (url.pathname.endsWith("/api/chat-navigation") && !new Headers(init?.headers).has(CHAT_EXPECTED_TARGET_HEADER)) {
          return Response.json({ version: 1, items: [], truncated: false });
        }
        chatReads.push({ path: url.pathname, target: parseChatExpectedTargetHeader(new Headers(init?.headers).get(CHAT_EXPECTED_TARGET_HEADER) ?? undefined), credentials: init?.credentials });
        const { gateway } = await (chatGateway ??= createSpaceChatGateway(token));
        const upstream = url.pathname.slice(gatewayPrefix.length) + url.search;
        const headers = new Headers(init?.headers);
        const refuseTarget = refuseTargetOnce && (scenario === "initial reader refused" ? url.pathname.endsWith("/api/chat-navigation")
          : url.pathname.endsWith(`/api/chats/${releaseChatId}`));
        if (refuseTarget) {
          refuseTargetOnce = false;
          // Replace the target at Gateway dispatch only. The identity probe still sees the original machine.
          vi.stubEnv("MATRIX_MACHINE_ID", "dispatch-replacement");
          try {
            const rejected = await gateway.request(upstream, { headers });
            refusedReads.push({ path: url.pathname, status: rejected.status });
            return new Response(await rejected.text(), { status: rejected.status, headers: rejected.headers });
          } finally { vi.stubEnv("MATRIX_MACHINE_ID", activeMachineId); }
        }
        const response = await gateway.request(upstream, { headers });
        if (scenario === "real retired Chat admission" && url.pathname === `${gatewayPrefix}/api/chats/${releaseChatId}`) {
          const bytes = new Uint8Array(await response.arrayBuffer());
          return new Response(new ReadableStream({ async pull(stream) {
            detailWaiting.resolve(response.status);
            await releaseDetail.promise;
            stream.enqueue(bytes);
            stream.close();
          } }), { status: response.status, headers: response.headers });
        }
        return new Response(await response.text(), { status: response.status, headers: response.headers });
      }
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
        const response = await app.request(`${STUDIO_SPACES_FIXTURE_ORIGIN}${path}`, { ...init, headers });
        if (path.endsWith(".members") && scenario === "retired membership") await heldMembership.promise;
        return response;
      }
      return Response.json([]);
    }));
    const switchConversation = vi.fn();
    const openBoundConversation = vi.fn(async (reader: { detail(chatId: string): Promise<unknown> }, chatId: string, _options: { signal: AbortSignal }) => {
      await reader.detail(chatId);
      return admission.promise;
    });
    const chat = {
      connected: true, gatewayUrl: getGatewayUrl(), navigationFresh: true, isCurrentAuthority: () => true,
      switchConversation, openBoundConversation, conversations: [
        { id: releaseChatId, preview: "Release summary", updatedAt: 2, canonicalRecord: { chat: { id: releaseChatId } } },
        { id: unrelatedChatId, preview: "Unrelated chat", updatedAt: 1, canonicalRecord: { chat: { id: unrelatedChatId } } },
      ],
    } as unknown as ChatState;
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function CanonicalHost() {
      const liveChat = useCanonicalChatState({ navigationScope: "fixture-bound-space", navigationGeneration: "space-session" });
      return <WebViewHost computerOwnerId={owner} sessionId="space-session" computerGatewayUrl={getGatewayUrl()} chat={liveChat} />;
    }
    render(<QueryClientProvider client={queries}>{scenario === "real bound transcript" || scenario === "real retired Chat admission" || scenario === "ready reader refused" ? <CanonicalHost /> :
      <WebViewHost computerOwnerId={owner} sessionId="space-session" computerGatewayUrl={getGatewayUrl()} chat={chat} />}</QueryClientProvider>);
    expect(screen.getByTestId("web-desktop")).toBeVisible();
    fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
    expect(screen.getByTestId("web-studio")).toBeVisible();
    fireEvent.click(await screen.findByRole("button", { name }));
    expect(useWindowManager.getState().windows).toHaveLength(0);
    if (scenario === "refused" || scenario === "ordinary document" || scenario === "confirmed empty" || scenario === "retired membership" || scenario === "initial reader refused") {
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
        } else if (scenario === "initial reader refused") {
          expect(await page.findByText("Space items unavailable")).toBeVisible();
          expect(refusedReads).toEqual([{ path: `${gatewayPrefix}/api/chat-navigation`, status: 409 }]);
          expect(calls.some(({ path }) => path.endsWith(".members"))).toBe(false);
          expect(page.queryByRole("button", { name: "Open Release summary" })).toBeNull();
          fireEvent.click(page.getByRole("button", { name: "Retry space items" }));
          expect(await page.findByRole("button", { name: "Open Release summary" })).toBeVisible();
          expect(chatReads.filter(({ path }) => path.endsWith("/api/chat-navigation"))).toHaveLength(2);
        } else if (scenario === "retired membership") {
          await waitFor(() => expect(calls.some(({ path }) => path.endsWith(".members"))).toBe(true));
          expect(await page.findByText("Loading space items")).toBeVisible();
          activeMachineId = "replacement-machine";
          vi.stubEnv("MATRIX_MACHINE_ID", activeMachineId);
          heldMembership.resolve();
          expect(await page.findByText("Space items unavailable")).toBeVisible();
          expect(page.queryByRole("button", { name: "Open Release summary" })).toBeNull();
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
    expect(calls).toContainEqual({ path: "/api/v1/studio.spaces.members", body: { items: expect.arrayContaining([
      { kind: "chat", computer, chatId: releaseChatId }, { kind: "chat", computer, chatId: unrelatedChatId },
    ]) } });
    fireEvent.click(screen.getByRole("button", { name: `Pin ${name}` }));
    const pinned = await screen.findByRole("region", { name: "Pinned" });
    expect(calls).toContainEqual({ path: "/api/v1/studio.spaces.update", body: { id, baseRevision: 1, pinned: true } });
    expect(within(pinned).getByRole("button", { name })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(pinned).getByRole("button", { name: `Open ${name} in tab` }));
    expect(useWindowManager.getState().windows[0]?.studioBuiltinRef).toEqual({ kind: "builtin", computerId: "local", path: "__space__", params: { space: studioScopeToken(`user:${id}`) } });
    expect(await screen.findByRole("heading", { level: 1, name })).toBeVisible();
    const tab = screen.getByRole("tab", { name: new RegExp(name) });
    const blockedTab = await screen.findByTitle(`${name} · ${computerLabel}`);
    expect(tab.closest(".ph-no-capture")).toBe(blockedTab);
    expect(screen.getByRole("button", { name: `Close ${name}` }).closest(".ph-no-capture")).toBe(blockedTab);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), { target: { value: "does not match" } });
    expect(screen.queryByRole("treeitem", { name: /Release summary/ })).toBeNull();
    if (scenario === "ready") {
      const { gateway } = await (chatGateway ??= createSpaceChatGateway(token));
      const headers = { authorization: `Bearer ${token}`, [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(expectedChatTarget) };
      const navigation = await gateway.request("/api/chat-navigation?version=1", { headers });
      expect(navigation.status).toBe(200);
      await expect(navigation.json()).resolves.toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ chat: expect.objectContaining({ id: releaseChatId, title: "Release summary" }) })]) });
      const detail = await gateway.request(`/api/chats/${releaseChatId}`, { headers });
      expect(detail.status).toBe(200);
      await expect(detail.json()).resolves.toMatchObject({ record: { chat: { id: releaseChatId } } });
      return;
    }
    fireEvent.click(await screen.findByRole("button", { name: "Open Release summary" }));
    if (scenario === "ready reader refused") {
      const page = within((await screen.findByRole("heading", { level: 1, name })).parentElement!);
      await waitFor(() => expect(refusedReads).toEqual([{ path: `${gatewayPrefix}/api/chats/${releaseChatId}`, status: 409 }]));
      expect(await page.findByText("Space items unavailable")).toBeVisible();
      expect(page.queryByRole("button", { name: "Open Release summary" })).toBeNull();
      expect(useWindowManager.getState().getFocusedWindow()?.path).toBe("__space__");
      fireEvent.click(page.getByRole("button", { name: "Retry space items" }));
      fireEvent.click(await page.findByRole("button", { name: "Open Release summary" }));
      const transcript = within(await screen.findByRole("region", { name: "Chat transcript" }));
      expect(transcript.getByRole("heading", { name: "Release summary" })).toBeVisible();
      expect(screen.queryByTestId("ambient-chat")).toBeNull();
      return;
    }
    if (scenario === "real retired Chat admission") {
      await expect(detailWaiting.promise).resolves.toBe(200);
      expect(useWindowManager.getState().getFocusedWindow()?.path).toBe("__space__");
      activeMachineId = "replacement-machine";
      vi.stubEnv("MATRIX_MACHINE_ID", activeMachineId);
      releaseDetail.resolve();
      const heading = await screen.findByRole("heading", { level: 1, name });
      const page = within(heading.parentElement!);
      expect(await page.findByText("Space items unavailable")).toBeVisible();
      expect(useWindowManager.getState().getFocusedWindow()?.path).toBe("__space__");
      expect(screen.queryByRole("region", { name: "Chat transcript" })).toBeNull();
      expect(screen.queryByTestId("ambient-chat")).toBeNull();
      return;
    }
    if (scenario === "real bound transcript") {
      const transcript = within(await screen.findByRole("region", { name: "Chat transcript" }));
      expect(transcript.getByRole("heading", { name: "Release summary" })).toBeVisible();
      expect(screen.queryByTestId("ambient-chat")).toBeNull();
      expect(useWindowManager.getState().getFocusedWindow()?.path).toBe("__chat__");
      const expectedRead = { path: `${gatewayPrefix}/api/chats/${releaseChatId}`, target: { status: "present", target: expectedChatTarget }, credentials: "omit" };
      const detailReads = () => chatReads.filter(({ path }) => path.endsWith(`/api/chats/${releaseChatId}`));
      expect(detailReads()).toEqual([expectedRead]);
      fireEvent.click(transcript.getByRole("button", { name: "Refresh" }));
      await waitFor(() => expect(detailReads()).toEqual([expectedRead, expectedRead]));
      return;
    }
    expect(switchConversation).not.toHaveBeenCalled();
    await waitFor(() => expect(openBoundConversation).toHaveBeenCalledExactlyOnceWith(expect.anything(), releaseChatId, { signal: expect.any(AbortSignal) }));
    expect(chatReads).toContainEqual({ path: `${gatewayPrefix}/api/chat-navigation`, target: { status: "present", target: expectedChatTarget }, credentials: "omit" });
    await waitFor(() => expect(chatReads).toContainEqual({
      path: `${gatewayPrefix}/api/chats/${releaseChatId}`, target: { status: "present", target: expectedChatTarget }, credentials: "omit",
    }));
    const signal = openBoundConversation.mock.calls[0]![2].signal;
    expect(signal.aborted).toBe(false);
    expect(useWindowManager.getState().windows.map(({ path }) => path)).toEqual(["__space__"]);
    if (scenario === "retired Open") {
      act(() => useWindowManager.getState().openWindow("Terminal", "__terminal__"));
      expect(signal.aborted).toBe(true);
    }
    if (scenario === "retired Space token") {
      const spaceWindow = useWindowManager.getState().focusedWindowId;
      act(() => useWindowManager.getState().openWindow("Another Space", "__space__", 0, {
        studioBuiltinRef: { kind: "builtin", computerId: "local", path: "__space__", params: { space: studioScopeToken(`user:${otherSpaceId}`) } },
      }));
      expect(useWindowManager.getState().focusedWindowId).toBe(spaceWindow);
      expect(signal.aborted).toBe(true);
    }
    await act(async () => {
      admission.resolve(scenario !== "refused Open");
      await openBoundConversation.mock.results[0]!.value;
    });
    const state = useWindowManager.getState();
    const admitted = scenario === "admitted Open" || scenario === "ordinary admitted Open";
    expect(state.getFocusedWindow()?.path).toBe(admitted ? "__chat__" : scenario === "retired Open" ? "__terminal__" : "__space__");
    expect(state.windows.some(({ path }) => path === "__chat__")).toBe(admitted);
    expect(switchConversation).not.toHaveBeenCalled();
  } finally {
    admission.resolve(false);
    heldMembership.resolve();
    releaseDetail.resolve();
    cleanup();
    unregister();
    if (chatGateway) await (await chatGateway).destroy();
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
    fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
    await waitFor(() => expect(capturedSignal).toBeDefined());
    clerk.user = { id: otherOwner };
    clerk.session = { id: "new-session", getToken: async () => newToken };
    rerender(host(otherOwner, "new-session"));
    expect(screen.getByTestId("web-desktop")).toBeVisible();
    expect(screen.queryByRole("button", { name: replacementName })).toBeNull();
    fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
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

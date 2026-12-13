// @vitest-environment jsdom
import React, { useState } from "react";
import { EditorView } from "@codemirror/view";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebViewHost } from "@/components/studio/WebViewHost";
import { useWebEditorAuthority } from "@/components/editor/useWebEditorAuthority";
import { useWebEditor } from "@/components/editor/web-editor-store";
import { getGatewayUrl } from "@/lib/gateway";
import { resetWindowManagerLayoutPersistenceForTests, useWindowManager } from "@/hooks/useWindowManager";
import type { ChatState } from "@/hooks/useChatState";
import { WebComputerBindingProvider } from "@/components/settings/sections/WebComputerBindingProvider";
import { DEFAULT_STUDIO_LAYOUT_PREFS } from "@matrix-os/contracts/studio";
import { useCommandStore } from "@/stores/commands";
import { routeAppBridgeLaunch } from "@/lib/builtin-apps";
import { useDesktopMode } from "@/stores/desktop-mode";
import { useWebStudioShell } from "@/stores/studio/studio-shell";

const clerk = vi.hoisted(() => ({
  user: { id: "alice-user" },
  session: { id: "alice-session", getToken: async () => "test-owner-bearer" },
}));
vi.mock("@clerk/nextjs", () => ({
  useClerk: () => clerk,
  useAuth: () => ({ userId: clerk.user.id }),
  useUser: () => ({ user: null }),
  useOrganization: () => ({ organization: null }),
  useOrganizationList: () => ({ isLoaded: false }),
}));
const flags = vi.hoisted(() => ({
  listeners: new Map<string, Set<(value: boolean) => void>>(),
}));
vi.mock("@/lib/posthog-client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/posthog-client")>(),
  getShellFeatureFlagSource: () => ({ subscribe(key: string, listener: (value: boolean) => void) {
    if (key !== "studio_v2" && key !== "studio_v2_shell") {
      listener(false);
      return () => undefined;
    }
    const listeners = flags.listeners.get(key) ?? new Set<(value: boolean) => void>();
    listeners.add(listener);
    flags.listeners.set(key, listeners);
    return () => { listeners.delete(listener); };
  } }),
}));

function flag(key: "studio_v2" | "studio_v2_shell", value: boolean) {
  act(() => flags.listeners.get(key)?.forEach((listener) => listener(value)));
}

function enableStudio() {
  flag("studio_v2", true);
  flag("studio_v2_shell", true);
}

vi.mock("@/components/UserButton", () => ({ UserButton: () => null }));
vi.mock("@/components/RuntimeIdentityBanner", () => ({ RuntimeIdentityBanner: () => null }));
vi.mock("@/components/Settings", () => ({ Settings: () => null }));
vi.mock("@/components/ChatApp", () => ({ ChatApp: () => null }));
vi.mock("@/components/onboarding/GettingStartedPopover", () => ({ GettingStartedPopover: () => null }));
vi.mock("@/hooks/useFileWatcher", () => ({ useFileWatcher: () => undefined }));

const slot = "owned-aabbccdd";
const explicitPath = `/vm/alice/~runtime/${slot}`;
const runtime = { handle: "alice", runtimeSlot: slot, machineId: "laptop-machine" };
const inventory = {
  items: [
    { handle: "alice", runtimeSlot: "primary", gatewayPath: "/vm/alice", kind: "customer", label: "Main Computer", availability: "available", capabilities: [] },
    { handle: runtime.handle, runtimeSlot: slot, gatewayPath: `/vm/alice?runtime=${slot}`, kind: "owned", label: "Build laptop", availability: "available", capabilities: [] },
  ],
  limit: 20, hasMore: false, selectedSlot: "primary",
};
const file = "notes.txt";
const etag = '"' + "0".repeat(64) + '"';
let query: QueryClient;
let heldIdentity: Promise<Response> | null;
let fileCalls: { path: string; method: string; body: BodyInit | null | undefined; match: string | null }[];

const owner = (userId: string) => ({ userId, runtimeScope: "runtime", storageKey: `shell:${userId}` });

function Host({ chat, launchAppPath, sessionId = clerk.session.id, userId = clerk.user.id }: {
  chat?: ChatState; launchAppPath: string; sessionId?: string; userId?: string;
}) {
  useWebEditorAuthority({ userId, sessionId, nativeCollaborationActorId: null, localAuthBypass: false });
  return <WebViewHost cacheScope={owner(userId)} sessionId={sessionId} chat={chat} launchAppPath={launchAppPath} />;
}

function start(launchAppPath: string, options: { chat?: ChatState; bound?: boolean } = {}) {
  const session = { key: clerk.session.id, isCurrent: () => true, token: clerk.session.getToken };
  const host = <Host launchAppPath={launchAppPath} chat={options.chat} />;
  return render(<QueryClientProvider client={query}>{options.bound
    ? <WebComputerBindingProvider session={session} ownerId={clerk.user.id} gatewayUrl={getGatewayUrl()}>{host}</WebComputerBindingProvider>
    : host}</QueryClientProvider>);
}

function shortcut() {
  fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
}

async function pickView(mode: "desktop" | "canvas") {
  const trigger = mode === "desktop" ? await screen.findByRole("tab", { name: "Desktop" })
    : await screen.findByRole("button", { name: "Workspace view" });
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Studio view" }));
  return screen.findByTestId("web-studio");
}

async function returnThroughStudioPicker(mode: "desktop" | "canvas") {
  fireEvent.click(screen.getByRole("button", { name: /Matrix.*switch view/i }));
  fireEvent.click(await screen.findByRole("option", { name: mode === "desktop" ? /^Desktop,/ : /^Canvas,/ }));
}

beforeEach(async () => {
  window.history.replaceState(null, "", `/vm/alice?runtime=${slot}`);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("WebSocket", class extends EventTarget { close() {} });
  localStorage.clear();
  localStorage.setItem("matrix.studio.shell.v1", JSON.stringify({ version: 0, state: {
    version: 1, active: false, lastNonStudioView: "desktop", layout: DEFAULT_STUDIO_LAYOUT_PREFS,
  } }));
  await act(async () => { await useWebStudioShell.persist.rehydrate(); });
  flags.listeners.clear();
  fileCalls = [];
  heldIdentity = null;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, window.location.origin);
    if (url.pathname === "/api/auth/computers") return Response.json(inventory);
    if (url.pathname === "/api/v1/computers.list") return Response.json({ ok: true, result: inventory });
    if (url.pathname.endsWith("/api/settings/onboarding-status")) return Response.json({ complete: true });
    if (url.pathname.endsWith("/api/shell/bootstrap")) return Response.json({ layout: { windows: [] }, apps: [], modules: [] });
    if (url.pathname === explicitPath + "/api/system/info" || url.pathname === "/api/system/info") {
      if (heldIdentity && new Headers(init?.headers).get("Authorization") === "Bearer test-owner-bearer") return heldIdentity;
      return Response.json({ runtime });
    }
    if (url.pathname === explicitPath + "/api/files/list") return Response.json({ entries: [{ name: file, type: "file" }] });
    if (url.pathname.endsWith("/api/files/blob") && url.searchParams.get("path") === file) {
      const method = init?.method ?? "GET";
      fileCalls.push({ path: url.pathname, method, body: init?.body, match: new Headers(init?.headers).get("If-Match") });
      if (url.pathname !== explicitPath + "/api/files/blob") return new Response(null, { status: 404 });
      return method === "PUT" ? Response.json({ ok: true }, { headers: { ETag: etag } }) : new Response("Saved text\n", { headers: { ETag: etag } });
    }
    if (url.pathname.endsWith("/api/apps")) return Response.json([]);
    return Response.json({});
  }));
  query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useDesktopMode.setState({ mode: "desktop", previousMode: null, _hydrated: true });
  useWebStudioShell.getState().setLayout({ sidebarCollapsed: false });
  useWindowManager.setState(useWindowManager.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  resetWindowManagerLayoutPersistenceForTests();
  query.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

describe("RC Web Studio opt-in", () => {
  it.each([
    ["desktop", false], ["canvas", false], ["desktop", true], ["canvas", true],
  ] as const)("keeps %s on startup (remembered Studio %s) and opens Studio from the RC View picker", async (mode, remembered) => {
    localStorage.setItem("matrix-os-desktop-mode", JSON.stringify({ version: 0, state: { mode } }));
    await act(async () => { await useDesktopMode.persist.rehydrate(); });
    if (remembered) {
      localStorage.setItem("matrix.studio.shell.v1", JSON.stringify({ version: 0, state: {
        version: 1, active: true, lastNonStudioView: mode, layout: { ...DEFAULT_STUDIO_LAYOUT_PREFS, sidebarWidth: 280 },
      } }));
      await act(async () => { await useWebStudioShell.persist.rehydrate(); });
    }
    useWindowManager.getState().openWindow("Artifact", "apps/artifact/index.html", 60);
    const id = useWindowManager.getState().focusedWindowId;
    start("apps/artifact/index.html");
    flag("studio_v2_shell", true);
    shortcut();
    expect(screen.queryByTestId("web-studio")).toBeNull();
    flag("studio_v2", true);
    expect(screen.queryByTestId("web-studio")).toBeNull();
    expect(useDesktopMode.getState().mode).toBe(mode);
    expect((await pickView(mode)).querySelector("[role=tab]")).toBeTruthy();
    expect(useWindowManager.getState().getWindow(id!)?.path).toBe("apps/artifact/index.html");
    if (remembered) expect(useWebStudioShell.getState().layout.sidebarWidth).toBe(280);
    await returnThroughStudioPicker(mode);
    expect(screen.queryByTestId("web-studio")).toBeNull();
    expect(useDesktopMode.getState().mode).toBe(mode);
  });

  it("rejects ambient launches, clears explicit intent across owner, route and flag changes, and accepts a fresh chord", async () => {
    const page = (userId: string) => <QueryClientProvider client={query}><Host userId={userId} launchAppPath="__studio__" /></QueryClientProvider>;
    const mounted = render(page("owner-a"));
    enableStudio();
    await screen.findByRole("tab", { name: "Desktop" });
    expect(useCommandStore.getState().commands.has("view:studio")).toBe(false);
    const open = vi.fn();
    act(() => routeAppBridgeLaunch("Studio", "/files/__studio__", open));
    expect(open).not.toHaveBeenCalled();
    expect(screen.queryByTestId("web-studio")).toBeNull();
    shortcut();
    await screen.findByTestId("web-studio");
    mounted.rerender(page("owner-b"));
    expect(screen.queryByTestId("web-studio")).toBeNull();
    mounted.rerender(page("owner-a"));
    expect(screen.queryByTestId("web-studio")).toBeNull();
    shortcut();
    await screen.findByTestId("web-studio");
    act(() => {
      window.history.pushState(null, "", "/vm/other?runtime=staging");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.queryByTestId("web-studio")).toBeNull();
    shortcut();
    await screen.findByTestId("web-studio");
    flag("studio_v2_shell", false);
    expect(screen.queryByTestId("web-studio")).toBeNull();
    shortcut();
    flag("studio_v2_shell", true);
    expect(screen.queryByTestId("web-studio")).toBeNull();
    shortcut();
    await screen.findByTestId("web-studio");
  });

  it("preserves the open Editor and its draft through the RC View picker round trip", async () => {
    useWindowManager.getState().openWindow("Editor", "__editor__", 70);
    const id = useWindowManager.getState().focusedWindowId!;
    start("__editor__");
    enableStudio();
    fireEvent.click(await screen.findByRole("treeitem", { name: file }));
    const textbox = await screen.findByRole("textbox", { name: "Edit " + file });
    const editor = EditorView.findFromDOM(textbox.closest<HTMLElement>(".cm-editor")!);
    if (!editor) throw new Error("CodeMirror did not mount");
    act(() => editor.dispatch({ changes: { from: 0, to: 5, insert: "Draft" } }));
    const placement = useWindowManager.getState().getWindow(id);
    const authority = useWebEditor.getState().scope;
    const studio = await pickView("desktop");
    expect(within(studio).queryByText("This page isn't available")).toBeNull();
    const activeEditor = await within(studio).findByRole("textbox", { name: "Edit " + file });
    expect(activeEditor.textContent).toBe("Draft text");
    expect(useWebEditor.getState().scope).toEqual(authority);
    fireEvent.keyDown(activeEditor, { key: "s", ctrlKey: true });
    await waitFor(() => expect(fileCalls).toEqual([
      { path: explicitPath + "/api/files/blob", method: "GET", body: undefined, match: null },
      { path: explicitPath + "/api/files/blob", method: "PUT", body: "Draft text\n", match: etag },
    ]));
    await returnThroughStudioPicker("desktop");
    expect((await screen.findByRole("textbox", { name: "Edit " + file })).textContent).toBe("Draft text");
    expect(useWindowManager.getState().getWindow(id)).toEqual(placement);
  });

  it("labels the verified non-primary runtime while keeping the RC sidebar and compact tabs", async () => {
    useWindowManager.getState().openWindow("Artifact", "apps/artifact/index.html", 60);
    start("apps/artifact/index.html", { bound: true });
    enableStudio();
    const studio = within(await pickView("desktop"));
    const sidebar = within(studio.getByRole("region", { name: "Sidebar scopes" }));
    expect(await sidebar.findByRole("button", { name: "Build laptop", exact: true })).toBeTruthy();
    expect(sidebar.queryByRole("button", { name: "Main computer", exact: true })).toBeNull();
    expect(studio.getByRole("tab", { name: "Artifact", exact: true }).querySelector(".st-machine-chip")).toBeNull();
    fireEvent.click(studio.getByRole("button", { name: "Close Artifact" }));
    expect(studio.getByText("Nothing open in Build laptop")).toBeTruthy();
  });
});

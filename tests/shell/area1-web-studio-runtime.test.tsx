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
import { useCanonicalChatState } from "@/hooks/useCanonicalChatState";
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
vi.mock("@/lib/posthog-client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/posthog-client")>(),
  getShellFeatureFlagSource: () => ({ subscribe(key: string, set: (value: boolean) => void) {
    set(key === "studio_v2" || key === "studio_v2_shell");
    return () => undefined;
  } }),
}));
vi.mock("@/components/UserButton", () => ({ UserButton: () => null }));
vi.mock("@/components/RuntimeIdentityBanner", () => ({ RuntimeIdentityBanner: () => null }));
vi.mock("@/components/Settings", () => ({ Settings: () => null }));
vi.mock("@/components/ChatApp", () => ({
  ChatApp: ({ onOpenSharedChat, onOpenSharedProject }: { onOpenSharedChat?: (id: string) => void; onOpenSharedProject?: (id: string) => void }) => (
    <>
      <button type="button" onClick={() => onOpenSharedChat?.(sharedScopeId)}>Open shared Chat</button>
      <button type="button" onClick={() => onOpenSharedProject?.(sharedScopeId)}>Open shared Project</button>
    </>
  ),
}));
vi.mock("@/components/onboarding/GettingStartedPopover", () => ({ GettingStartedPopover: () => null }));
vi.mock("@/hooks/useFileWatcher", () => ({ useFileWatcher: () => undefined }));

const sharedScopeId = "10000000-0000-4000-8000-000000000001";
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

function Host({ chat, launchAppPath }: { chat?: ChatState; launchAppPath: string }) {
  const userId = clerk.user.id;
  const sessionId = clerk.session.id;
  const [documentGatewayUrl] = useState(getGatewayUrl);
  useWebEditorAuthority({ userId, sessionId, nativeCollaborationActorId: null, localAuthBypass: false });
  return <WebViewHost computerOwnerId={userId} computerGatewayUrl={documentGatewayUrl} sessionId={sessionId} chat={chat} launchAppPath={launchAppPath} />;
}

function start(launchAppPath: string, chat?: ChatState) {
  return render(<QueryClientProvider client={query}><Host launchAppPath={launchAppPath} chat={chat} /></QueryClientProvider>);
}

function CanonicalChatHost() {
  const chat = useCanonicalChatState({ navigationScope: "alice-user/owned-aabbccdd", navigationGeneration: clerk.session.id });
  return <Host chat={chat} launchAppPath="__chat__" />;
}

function enterStudio() {
  fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
  return screen.findByTestId("web-studio");
}

beforeEach(() => {
  window.history.replaceState(null, "", `/vm/alice?runtime=${slot}`);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("WebSocket", class extends EventTarget { close() {} });
  fileCalls = [];
  heldIdentity = null;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, window.location.origin);
    if (url.pathname === "/api/auth/computers") return Response.json(inventory);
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
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

describe("Area 1 Web Studio runtime and Editor", () => {
  it.each(["desktop", "canvas"] as const)("keeps the existing %s Editor window, dirty draft, and runtime through Studio and back", async (mode) => {
    useDesktopMode.setState({ mode });
    const windows = useWindowManager.getState();
    windows.openWindow("Editor", "__editor__", 70);
    const id = useWindowManager.getState().focusedWindowId!;
    start("__editor__");
    fireEvent.click(await screen.findByRole("treeitem", { name: file }));
    const textbox = await screen.findByRole("textbox", { name: "Edit " + file });
    const view = EditorView.findFromDOM(textbox.closest<HTMLElement>(".cm-editor")!);
    if (!view) throw new Error("CodeMirror did not mount");
    act(() => view.dispatch({ changes: { from: 0, to: 5, insert: "Draft" } }));
    const placement = useWindowManager.getState().getWindow(id);
    const authority = useWebEditor.getState().scope;
    const studio = await enterStudio();
    expect(within(studio).queryByText("This page isn't available")).toBeNull();
    const studioEditor = await within(studio).findByRole("textbox", { name: "Edit " + file });
    expect(studioEditor.textContent).toBe("Draft text");
    expect(useWebEditor.getState().scope).toEqual(authority);
    expect(useWindowManager.getState().focusedWindowId).toBe(id);
    expect(useWindowManager.getState().getWindow(id)).toEqual(placement);
    fireEvent.keyDown(studioEditor, { key: "s", ctrlKey: true });
    await waitFor(() => expect(fileCalls).toEqual([
      { path: explicitPath + "/api/files/blob", method: "GET", body: undefined, match: null },
      { path: explicitPath + "/api/files/blob", method: "PUT", body: "Draft text\n", match: etag },
    ]));
    fireEvent.click(within(studio).getByRole("radio", { name: mode === "desktop" ? "Desktop" : "Canvas" }));
    expect(screen.queryByTestId("web-studio")).toBeNull();
    expect((await screen.findByRole("textbox", { name: "Edit " + file })).textContent).toBe("Draft text");
    expect(useWebEditor.getState().scope).toEqual(authority);
    expect(useDesktopMode.getState().mode).toBe(mode);
    expect(useWindowManager.getState().focusedWindowId).toBe(id);
    expect(useWindowManager.getState().getWindow(id)).toEqual(placement);
  });

  it.each([`/vm/alice?runtime=${slot}`, "/"])("uses the verified runtime from %s for the selected row, chip, status and empty copy", async (path) => {
    window.history.replaceState(null, "", path);
    useWindowManager.getState().openWindow("Artifact", "apps/artifact/index.html", 60);
    const id = useWindowManager.getState().focusedWindowId!;
    const chat = { connected: false, conversations: [] } as unknown as ChatState;
    let resolveIdentity!: (response: Response) => void;
    heldIdentity = new Promise((resolve) => { resolveIdentity = resolve; });
    start("apps/artifact/index.html", chat);
    const studio = within(await enterStudio());
    expect(studio.queryByRole("listbox", { name: "Computers" })).toBeNull();
    expect(within(studio.getByRole("tab", { name: /Artifact/ })).getByText("Current computer")).toBeTruthy();
    await act(async () => { resolveIdentity(Response.json({ runtime })); });
    const choices = within(await studio.findByRole("listbox", { name: "Computers" }));
    expect(await choices.findByRole("option", { name: /^Build laptop,/ })).toBeTruthy();
    expect(choices.queryByRole("option", { name: /^Main/i })).toBeNull();
    const row = studio.getByRole("treeitem", { name: /^Artifact,/ });
    expect(row.id).toBe(`st-row-s:computer:${slot}:${id}`);
    expect(row.getAttribute("aria-selected")).toBe("true");
    const tab = studio.getByRole("tab", { name: /Artifact/ });
    expect(within(tab).getByText("Build laptop").closest(".ph-no-capture")).not.toBeNull();
    expect(tab.closest('[title="Artifact · Build laptop"]')?.closest(".ph-no-capture")).toBeTruthy();
    expect(studio.getByLabelText("Computers: Build laptop offline").closest(".ph-no-capture")).not.toBeNull();
    fireEvent.click(studio.getByRole("button", { name: "Close Artifact" }));
    expect(studio.getByText("Nothing open on Build laptop").closest(".ph-no-capture")).not.toBeNull();
    expect(studio.queryByText(/Nothing open on Main/i)).toBeNull();
  });

  it.each([["Chat", "chat"], ["Project", "project"]] as const)("clears the old computer when Studio opens a shared %s in the same document", async (label, route) => {
    useWindowManager.getState().openWindow("Chat", "__chat__", 60);
    const id = useWindowManager.getState().focusedWindowId!;
    render(<QueryClientProvider client={query}><CanonicalChatHost /></QueryClientProvider>);
    const root = await enterStudio();
    const studio = within(root);
    const tab = studio.getByRole("tab", { name: /Chat/ });
    expect(await within(tab).findByText("Build laptop")).toBeTruthy();
    expect(studio.getByRole("option", { name: /^Build laptop,/ })).toBeTruthy();

    fireEvent.click(studio.getByRole("button", { name: `Open shared ${label}` }));

    expect(window.location.pathname).toBe(`/shared/${route}/${sharedScopeId}`);
    expect(screen.getByTestId("web-studio")).toBe(root);
    expect(studio.getByRole("tab", { name: /Chat/ }).id).toBe(`st-tab-${id}`);
    expect(studio.queryByRole("option", { name: /^Build laptop,/ })).toBeNull();
    expect(studio.queryByRole("treeitem", { name: /^Chat,/ })).toBeNull();
    expect(tab.closest('[title="Chat · Build laptop"]')).toBeNull();
    expect(studio.queryByText("Build laptop")).toBeNull();
    expect(studio.queryByLabelText("Computers: Build laptop offline")).toBeNull();
    expect(studio.getByLabelText("Computers: No computers")).toBeTruthy();

    act(() => {
      window.history.replaceState(null, "", `/vm/alice?runtime=${slot}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(await within(tab).findByText("Build laptop")).toBeTruthy();
  });

});

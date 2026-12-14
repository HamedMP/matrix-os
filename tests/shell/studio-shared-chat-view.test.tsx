// @vitest-environment jsdom
// Spec 2789 §19 (ENG-767): a shared Chat opened as a Web Studio `__shared__` tab mounts WS-5's shared conversation
// behind fid-shell's gate. Faults detected: a chat locator still showing the "coming" placeholder; the composer offered
// from the panel's own read when the gate verified a lower role; Message team starting an AI run; a non-chat kind losing
// its placeholder; a view whose stream reports the scope gone leaving the tab open or re-authorizing it.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SCOPE_ID = "6f1c2a4e-0b7d-4c1e-9a52-3e8f7d6c5b4a";
const RUNTIME = "vps:0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f";
const mock = vi.hoisted(() => ({
  gateRole: "editor" as "viewer" | "editor" | "owner",
  panelRole: "editor" as "viewer" | "editor" | "owner",
  kind: "chat" as string,
  gateReads: 0,
  posts: [] as string[],
  onUnavailable: null as null | (() => void),
  unsubscribe: vi.fn(),
  /** The next owner read waits on this, so a test can see the tab while the gate re-checks. */
  heldRead: null as null | Promise<void>,
  revoked: false,
}));

function scope(role: "viewer" | "editor" | "owner") {
  const writable = role !== "viewer";
  return {
    id: SCOPE_ID, ownerId: "user_owner", organizationId: "org_alpha", kind: mock.kind, resourceId: "chat_1", membershipMode: "direct",
    lifecycle: "shared", revision: "1", authEpoch: "1", authorityGeneration: "2", role,
    capabilities: { read: true, discuss: writable, manageMembers: role === "owner", requestAi: writable },
  };
}

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ isLoaded: true, userId: "user_editor" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../../shell/src/hooks/useBrowserOrigin", () => ({ useBrowserOrigin: () => "https://app.matrix-os.com" }));
vi.mock("../../shell/src/lib/collaboration-organization", () => {
  const api = {
    baseUrl: "https://app.matrix-os.com",
    direct: { requestScope: async () => {
      mock.gateReads += 1;
      if (mock.heldRead) await mock.heldRead;
      // A revoked share still answers the read, without read access.
      const body = mock.revoked ? { ...scope(mock.gateRole), capabilities: { read: false, discuss: false, manageMembers: false, requestAi: false } } : scope(mock.gateRole);
      return { body, runtimeId: RUNTIME };
    } },
    get: vi.fn(async (path: string) => {
      if (path.includes("/discussion/messages")) return { messages: [], latestSequence: "0" };
      if (path.split("?")[0]!.endsWith("/chat/requests")) return { requests: [], approvals: [], capability: { status: "available" }, resourceRevision: "1" };
      if (path.includes("/chat/messages")) return { messages: [{
        id: "msg_one", chatId: "chat_1", sequence: "1", role: "user", state: "committed", purpose: "discussion",
        actor: { actorId: "user_owner", displayName: "Nima" }, parts: [{ type: "text", text: "Fails 1 in 5 runs" }],
        createdAt: "2026-12-10T10:02:00.000Z",
      }] };
      if (path.endsWith("/chat")) return { id: "chat_1", scopeId: SCOPE_ID, title: "Flaky reconnect test", lifecycle: "active", revision: "1", messageCount: "1" };
      if (path.endsWith(`/scopes/${SCOPE_ID}`)) return scope(mock.panelRole);
      throw new Error(`Unexpected GET ${path}`);
    }),
    post: vi.fn(async (path: string) => { mock.posts.push(path); return { id: "msg_two" }; }),
    patch: vi.fn(async () => ({ readThroughSeq: "1", pinned: false, muted: false })),
    delete: vi.fn(),
    subscribe: vi.fn((_scope: string, _onEvent: () => void, onUnavailable: () => void) => {
      mock.onUnavailable = onUnavailable;
      return mock.unsubscribe;
    }),
  };
  return { useShellCollaborationApi: () => api };
});

import { studioSharedRef, StudioSharedSurface } from "@matrix-os/ui/studio";
import { OrganizationStateProvider } from "../../shell/src/lib/collaboration-organization-state";
import { WebStudioSharedProvider } from "../../shell/src/lib/studio-shared-host";

function surface(kind: "chat" | "project" = "chat") {
  const locator = { scopeId: SCOPE_ID, runtimeId: RUNTIME, ownerId: "user_owner", kind, authorityGeneration: 2 };
  return render(
    <OrganizationStateProvider value={{ status: "member", organizationId: "org_alpha" }}>
      <WebStudioSharedProvider close={vi.fn()}><StudioSharedSurface tabId="w1" tabRef={studioSharedRef(locator)!} active /></WebStudioSharedProvider>
    </OrganizationStateProvider>,
  );
}

describe("Web Studio shared Chat tab", () => {
  beforeEach(() => {
    mock.gateRole = "editor";
    mock.panelRole = "editor";
    mock.kind = "chat";
    mock.gateReads = 0;
    mock.posts = [];
    mock.onUnavailable = null;
    mock.unsubscribe.mockClear();
    mock.heldRead = null;
    mock.revoked = false;
    window.localStorage.clear();
  });
  afterEach(cleanup);

  it("mounts the shared conversation for a chat locator instead of the placeholder", async () => {
    surface();
    expect(await screen.findByText("Fails 1 in 5 runs")).toBeVisible();
    expect(document.querySelector('[data-slot="native-shared-chat"]')).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Opening shared chats in Studio is coming" })).toBeNull();
  });

  it("follows the gate's Viewer role: no composer, even when the panel's own read says Editor", async () => {
    mock.gateRole = "viewer";
    surface();
    expect(await screen.findByText("You are a viewer. You can read this chat and the team discussion.")).toBeVisible();
    expect(screen.queryByLabelText("Message Chat")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  it("gives an Editor Message team and Ask the agent; Message team posts no AI request", async () => {
    surface();
    await waitFor(() => expect(screen.getByRole("button", { name: "Ask the agent" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Message team" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByLabelText("Message Chat"), { target: { value: "Same on my iMac" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mock.posts).toEqual([`/api/collaboration/scopes/${SCOPE_ID}/chat/messages`]));
  });

  it("keeps the placeholder for a kind without its Studio view yet", async () => {
    mock.kind = "project";
    surface("project");
    expect(await screen.findByRole("region", { name: "Opening shared projects in Studio is coming" })).toBeInTheDocument();
    expect(document.querySelector('[data-slot="native-shared-chat"]')).toBeNull();
  });

  it("puts team notes in the conversation, with no separate Discussion panel or button", async () => {
    surface();
    const note = (await screen.findByText("Fails 1 in 5 runs")).closest("article")!;
    expect(note).toHaveTextContent("Nima");
    expect(note).toHaveTextContent("To the team");
    expect(screen.queryByRole("button", { name: "Open discussion" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Discussion" })).toBeNull();
    expect(screen.queryByText("Discussion")).toBeNull();
  });

  // fid-shell's gate: the view's unavailable report hides the view at once and re-checks the owner exactly once.
  it("hides the conversation at once when its stream reports the scope gone, re-checks once, and a revoked answer ends it", async () => {
    surface();
    expect(await screen.findByText("Fails 1 in 5 runs")).toBeVisible();
    await waitFor(() => expect(mock.onUnavailable).toBeTypeOf("function"));
    const reads = mock.gateReads;
    let release!: () => void;
    mock.heldRead = new Promise<void>((resolve) => { release = resolve; });
    mock.revoked = true;
    act(() => mock.onUnavailable!());

    expect(document.querySelector('[data-slot="native-shared-chat"]')).toBeNull();
    expect(screen.queryByText("Fails 1 in 5 runs")).toBeNull();
    expect(mock.unsubscribe).toHaveBeenCalled();
    await waitFor(() => expect(mock.gateReads).toBe(reads + 1));
    await act(async () => { release(); });
    expect(await screen.findByRole("region", { name: "You no longer have access" })).toBeInTheDocument();
    expect(mock.gateReads).toBe(reads + 1);
    expect(document.querySelector('[data-slot="native-shared-chat"]')).toBeNull();
  });
});

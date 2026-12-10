// @vitest-environment jsdom
// Inbox per-row actions, item 1 (WS-4 69bd57f7d4): a row whose terminal or agent has a pending approval shows that
// approval's exact summary and offers Approve + Open. Approve submits the displayed approval through WS-4's approveOnce
// (digest, generation and revision kept); a stale winner reads "Already decided on another device." and refreshes.
// Faults detected: Approve offered with no matching offer or no allow_once; the summary not shown before deciding; the
// decision built from anything but the displayed approval; a stale winner or other failure leaking server text; the
// offer looked up on the wrong runtime slot.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ActivityInboxItem, AgentApproval } from "@matrix-os/contracts/agents-orchestration";
import { AgentsClientError, emptyComputerInbox, type ComputerInboxState, type SharedAgentsInbox } from "@matrix-os/ui/agents";
import { StudioInboxContext, StudioInboxSurface, type SidebarSources } from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(cleanup);

const NOW = Date.parse("2026-12-10T12:00:00Z");
const APPROVAL_ID = "11111111-1111-4111-8111-111111111111";
const DIGEST = `sha256:${"a".repeat(64)}`;
const SOURCES: SidebarSources = {
  computers: [{
    id: "computer:main", label: "Main", kind: "matrix", connection: "connected", projects: [],
    terminals: [
      { id: "tws_a:tt_deploy", title: "deploy", status: "needs-you", incarnation: `ti_${"1".repeat(32)}`, updatedAt: new Date(NOW - 60_000).toISOString() },
      { id: "tws_a:tt_other", title: "other", status: "needs-you", updatedAt: new Date(NOW - 120_000).toISOString() },
    ],
  }],
  now: NOW,
};

function approval(overrides: Partial<AgentApproval> = {}): AgentApproval {
  return {
    id: APPROVAL_ID, nodeId: "node-1", workspaceId: "tws_a", tabId: "tt_deploy", harness: "claude", requestId: "req-1", sessionGeneration: "sess-123456789",
    actionSummary: "Bash: git push origin main", actionDigest: DIGEST, options: [{ decision: "allow_once", label: "Approve" }, { decision: "deny", label: "Deny" }],
    state: "pending", decision: null, decidedVia: null, decisionId: null, revision: 3, holdUntil: new Date(NOW + 60_000).toISOString(),
    expiresAt: new Date(NOW + 600_000).toISOString(), createdAt: new Date(NOW - 60_000).toISOString(), decidedAt: null, appliedAt: null, ...overrides,
  } as AgentApproval;
}

function offer(): ActivityInboxItem {
  return {
    id: "22222222-2222-4222-8222-222222222222", source: "approval", sourceRef: APPROVAL_ID, kind: "approval", state: "open", revision: 1, title: "deploy",
    preview: "Bash: git push", harness: "claude", computerId: null, target: { kind: "approval", approvalId: APPROVAL_ID, workspaceId: "tws_a", tabId: "tt_deploy" },
    actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null, createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), seq: 1,
  } as ActivityInboxItem;
}

function fakeInbox(client: { approvals: { get: (id: string) => Promise<AgentApproval>; decide: ReturnType<typeof vi.fn> } }) {
  const state: ComputerInboxState = { ...emptyComputerInbox("main", "Main"), status: "ready", connection: "live", items: { a: offer() } };
  const snapshot = [state] as const;
  const clientFor = vi.fn((slot: string) => (slot === "main" ? client : null));
  const retry = vi.fn();
  const store = { getSnapshot: () => snapshot, subscribe: () => () => undefined, clientFor, retry };
  return { inbox: { store: () => store, reset: () => undefined } as unknown as SharedAgentsInbox, clientFor, retry };
}

function renderWith(client: Parameters<typeof fakeInbox>[0]) {
  const notify = { message: vi.fn(), error: vi.fn() };
  const { inbox, clientFor, retry } = fakeInbox(client);
  const onOpen = vi.fn();
  render(
    <StudioInboxContext.Provider value={{ sources: SOURCES, onOpen, notify, approvals: { inbox, device: "web" } }}>
      <StudioInboxSurface />
    </StudioInboxContext.Provider>,
  );
  return { notify, clientFor, retry, onOpen };
}

const row = (name: RegExp) => screen.getByRole("listitem", { name });

describe("Inbox Approve", () => {
  it("shows the pending approval's exact summary and approves the displayed approval once", async () => {
    const decide = vi.fn(async () => ({ approval: approval({ state: "approved", decision: "allow_once" }) }));
    const { clientFor, onOpen } = renderWith({ approvals: { get: async () => approval(), decide } });
    await waitFor(() => expect(within(row(/deploy/)).getByRole("button", { name: "Approve" })).toBeInTheDocument());
    expect(clientFor).toHaveBeenCalledWith("main");
    expect(row(/deploy/).querySelector(".st-inbox-item-sub")).toHaveTextContent("Bash: git push origin main");
    // A row with no offer keeps plain Open.
    expect(within(row(/other/)).queryByRole("button", { name: "Approve" })).toBeNull();
    fireEvent.click(within(row(/deploy/)).getByRole("button", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ title: "deploy" }));
    await act(async () => { fireEvent.click(within(row(/deploy/)).getByRole("button", { name: "Approve" })); });
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith(APPROVAL_ID, expect.objectContaining({
      decision: "allow_once", actionDigest: DIGEST, sessionGeneration: "sess-123456789", revision: 3, device: "web",
    }));
  });

  it("hides Approve when the approval has no allow_once", async () => {
    const get = vi.fn(async () => approval({ options: [{ decision: "deny", label: "Deny" }] }));
    renderWith({ approvals: { get, decide: vi.fn() } });
    await waitFor(() => expect(get).toHaveBeenCalled());
    await act(async () => undefined);
    expect(within(row(/deploy/)).queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("a stale winner says it was decided elsewhere and refreshes; other failures say try again, never server text", async () => {
    const decided = approval({ state: "denied", decision: "deny", decidedVia: "iPhone" });
    const decide = vi.fn()
      .mockRejectedValueOnce(new AgentsClientError("network"))
      .mockRejectedValueOnce(new AgentsClientError("stale_approval", 409, decided));
    const { notify, retry } = renderWith({ approvals: { get: async () => approval(), decide } });
    await waitFor(() => expect(within(row(/deploy/)).getByRole("button", { name: "Approve" })).toBeInTheDocument());
    await act(async () => { fireEvent.click(within(row(/deploy/)).getByRole("button", { name: "Approve" })); });
    expect(notify.error).toHaveBeenLastCalledWith("Couldn't approve. Try again.");
    await act(async () => { fireEvent.click(within(row(/deploy/)).getByRole("button", { name: "Approve" })); });
    expect(notify.error).toHaveBeenLastCalledWith("Already decided on another device.");
    expect(retry).toHaveBeenCalledWith("main");
    await waitFor(() => expect(within(row(/deploy/)).queryByRole("button", { name: "Approve" })).toBeNull());
  });
});

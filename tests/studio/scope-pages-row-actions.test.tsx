// @vitest-environment jsdom
// Scope page row actions (ENG-756): the space and computer pages list the same items the Inbox does, so a row there
// offers the Inbox's per-row actions from the host's same adapters (Approve on a pending approval, with its summary;
// Open logs + Restart on a failed gateway terminal), built by the Inbox's own builders, then Open.
// Faults detected: a page row offering only Open while the Inbox offers Approve/Restart for the same item; an Approve
// with no visible summary; actions acting on a different item than the row; the logs panel never mounting on a page;
// pages offering actions with no adapter at hand.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ActivityInboxItem, AgentApproval } from "@matrix-os/contracts/agents-orchestration";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { emptyComputerInbox, type ComputerInboxState, type SharedAgentsInbox } from "@matrix-os/ui/agents";
import {
  DEFAULT_SIDEBAR_CONFIG, STUDIO_COMPUTER_PAGE_PATH, STUDIO_SPACE_PAGE_PATH, StudioComputerPageSurface, StudioInboxContext, StudioInboxSurface,
  StudioScopePageContext, StudioSpacePageSurface, studioScopeToken,
  type InboxTerminalOps, type SidebarSources, type StudioInboxHost, type StudioScopePageHost,
} from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(cleanup);

const NOW = Date.parse("2026-12-10T12:00:00Z");
const at = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const INC = `ti_${"a".repeat(32)}`;
const APPROVAL_ID = "11111111-1111-4111-8111-111111111111";
const DIGEST = `sha256:${"a".repeat(64)}`;
const SOURCES: SidebarSources = {
  computers: [{
    id: "computer:main", label: "Main", kind: "matrix", connection: "connected", projects: [{ id: "kiki", name: "kiki", folder: "code/kiki" }],
    terminals: [
      { id: "tws_a:tt_build", title: "build", status: "failed", incarnation: INC, exitCode: 2, projectId: "kiki", updatedAt: at(5) },
      { id: "tws_a:tt_deploy", title: "deploy", status: "needs-you", incarnation: `ti_${"1".repeat(32)}`, projectId: "kiki", updatedAt: at(1) },
      { id: "tws_a:tt_idle", title: "idle-shell", status: "working", projectId: "kiki", updatedAt: at(2) },
    ],
  }],
  now: NOW,
};
const spaceRef: StudioTabRef = { kind: "builtin", computerId: "local", path: STUDIO_SPACE_PAGE_PATH, params: { space: studioScopeToken("proj:kiki") } };
const computerRef: StudioTabRef = { kind: "builtin", computerId: "local", path: STUDIO_COMPUTER_PAGE_PATH, params: { computer: studioScopeToken("computer:main") } };

function approval(): AgentApproval {
  return {
    id: APPROVAL_ID, nodeId: "node-1", workspaceId: "tws_a", tabId: "tt_deploy", harness: "claude", requestId: "req-1", sessionGeneration: "sess-123456789",
    actionSummary: "Bash: git push origin main", actionDigest: DIGEST, options: [{ decision: "allow_once", label: "Approve" }, { decision: "deny", label: "Deny" }],
    state: "pending", decision: null, decidedVia: null, decisionId: null, revision: 3, holdUntil: new Date(NOW + 60_000).toISOString(),
    expiresAt: new Date(NOW + 600_000).toISOString(), createdAt: at(1), decidedAt: null, appliedAt: null,
  } as AgentApproval;
}

function offer(): ActivityInboxItem {
  return {
    id: "22222222-2222-4222-8222-222222222222", source: "approval", sourceRef: APPROVAL_ID, kind: "approval", state: "open", revision: 1, title: "deploy",
    preview: "Bash: git push", harness: "claude", computerId: null, target: { kind: "approval", approvalId: APPROVAL_ID, workspaceId: "tws_a", tabId: "tt_deploy" },
    actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null, createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), seq: 1,
  } as ActivityInboxItem;
}

/** One host's adapters, handed to both the Inbox and the scope pages (as Electron and Web do). */
function adapters() {
  const decide = vi.fn(async () => ({ approval: { ...approval(), state: "approved", decision: "allow_once" } }));
  const client = { approvals: { get: async () => approval(), decide } };
  const state: ComputerInboxState = { ...emptyComputerInbox("main", "Main"), status: "ready", connection: "live", items: { a: offer() } };
  const snapshot = [state] as const;
  const store = { getSnapshot: () => snapshot, subscribe: () => () => undefined, clientFor: (slot: string) => (slot === "main" ? client : null), retry: vi.fn() };
  const inbox = { store: () => store, reset: () => undefined } as unknown as SharedAgentsInbox;
  const ops: InboxTerminalOps = { logs: vi.fn(async () => ({ screen: "", history: "error: build failed", lines: 1, exitCode: 2 })), restart: vi.fn(), openTab: vi.fn() };
  const notify = { message: vi.fn(), error: vi.fn() };
  const rowActions = { notify, approvals: { inbox, device: "web" as const }, terminalOps: (computerId: string) => (computerId === "computer:main" ? ops : null) };
  return { rowActions, decide, ops };
}

/** A row's action buttons (not its title or the computer page's space link), in order. */
function actionsOf(name: RegExp) {
  const actions = screen.getByRole("listitem", { name }).querySelector<HTMLElement>(".st-inbox-item-actions, .st-scope-item-actions");
  return actions ? within(actions).getAllByRole("button").map((button) => button.textContent) : [];
}

function inboxActions(rowActions: ReturnType<typeof adapters>["rowActions"]) {
  const host: StudioInboxHost = { sources: SOURCES, onOpen: vi.fn(), ...rowActions };
  return render(<StudioInboxContext.Provider value={host}><StudioInboxSurface /></StudioInboxContext.Provider>);
}

function scopePage(surface: "space" | "computer", extra: Partial<StudioScopePageHost> = {}) {
  const onOpen = vi.fn();
  const host: StudioScopePageHost = { sources: SOURCES, config: { ...DEFAULT_SIDEBAR_CONFIG, thenBy: "status" }, onOpen, ...extra };
  const view = render(
    <StudioScopePageContext.Provider value={host}>
      {surface === "space" ? <StudioSpacePageSurface tabRef={spaceRef} /> : <StudioComputerPageSurface tabRef={computerRef} />}
    </StudioScopePageContext.Provider>,
  );
  return { view, onOpen };
}

describe("Scope page row actions", () => {
  it("a failed terminal and a pending approval offer the Inbox's actions on the space and computer pages", async () => {
    const { rowActions } = adapters();
    const inbox = inboxActions(rowActions);
    await waitFor(() => expect(actionsOf(/^deploy/)).toContain("Approve"));
    const expected = { build: actionsOf(/^build/), deploy: actionsOf(/^deploy/) };
    expect(expected.build).toEqual(["Open logs", "Restart", "Open"]);
    expect(expected.deploy).toEqual(["Approve", "Open"]);
    inbox.unmount();

    for (const surface of ["space", "computer"] as const) {
      const { view } = scopePage(surface, { rowActions });
      await waitFor(() => expect(actionsOf(/^deploy/)).toEqual(expected.deploy));
      expect(actionsOf(/^build/)).toEqual(expected.build);
      // The approval's summary shows on the row before deciding, as in the Inbox.
      expect(screen.getByRole("listitem", { name: /^deploy/ })).toHaveTextContent("Bash: git push origin main");
      // An item that waits on nobody keeps plain Open.
      expect(actionsOf(/^idle-shell/)).toEqual(["Open"]);
      view.unmount();
    }
  });

  it("the actions act on the row's own item; Open still uses the page host's row opener; the logs panel mounts", async () => {
    const { rowActions, decide, ops } = adapters();
    const { onOpen } = scopePage("computer", { rowActions });
    const deploy = () => screen.getByRole("listitem", { name: /^deploy/ });
    await waitFor(() => expect(within(deploy()).getByRole("button", { name: "Approve" })).toBeInTheDocument());
    await act(async () => { fireEvent.click(within(deploy()).getByRole("button", { name: "Approve" })); });
    expect(decide).toHaveBeenCalledWith(APPROVAL_ID, expect.objectContaining({ decision: "allow_once", actionDigest: DIGEST, revision: 3, device: "web" }));
    const build = screen.getByRole("listitem", { name: /^build/ });
    fireEvent.click(within(build).getByRole("button", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ type: "session", key: "t:computer:main:tws_a:tt_build" }));
    await act(async () => { fireEvent.click(within(build).getByRole("button", { name: "Open logs" })); });
    expect(ops.logs).toHaveBeenCalledWith({ workspaceId: "tws_a", tabId: "tt_build", incarnation: INC }, expect.any(AbortSignal));
    expect(await within(await screen.findByRole("dialog")).findByText(/error: build failed/)).toBeInTheDocument();
  });

  it("without the host's adapters, page rows keep Open only", () => {
    scopePage("space");
    expect(actionsOf(/^build/)).toEqual(["Open"]);
    expect(actionsOf(/^deploy/)).toEqual(["Open"]);
  });
});

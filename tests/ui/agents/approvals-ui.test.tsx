// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsInboxStore, type AgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import * as approvalActions from "../../../packages/ui/src/agents";
import { applyInboxPage, emptyComputerInbox } from "../../../packages/ui/src/agents/inbox-model";
import { ApprovalCard, expiryText } from "../../../packages/ui/src/agents/ApprovalCard";
import { useAgentToasts } from "../../../packages/ui/src/agents/agent-toasts";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services";
import { createAgentsTestDb, OWNER, terminalItem } from "../../gateway/agents/support";
import { gatewayTransport } from "./support";

const DIGEST = "e".repeat(64);
const CALLER = { sessionName: `matrix-w-${"4".repeat(32)}`, paneId: "1" };

describe("approvals in the UI (real card, client, routes and service)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let store: AgentsInboxStore | null = null;

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main" });
  });
  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    store?.stop();
    store = null;
    await services.close();
    await fixture.close();
  });

  const raise = () => services.approvals.register(OWNER, { workspaceId: "w1", tabId: "t1", title: "Claude Code" }, {
    caller: CALLER, harness: "claude", requestId: `req-${Math.random().toString(16).slice(2)}`, sessionGeneration: "sess-123456789", actionSummary: "Bash: git push origin main", actionDigest: DIGEST,
  });

  it.each([
    { platform: "Linux x86_64", device: "linux", shortcut: "Ctrl+Enter", modifier: "ctrlKey" },
    { platform: "MacIntel", device: "mac", shortcut: "⌘↵", modifier: "metaKey" },
  ])("shows and handles the approval shortcut on $device", async ({ platform, device, shortcut, modifier }) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const approval = await raise();
    const client = createAgentsClient(gatewayTransport(services));
    const decide = vi.spyOn(client.approvals, "decide");
    render(<><button type="button">Another task</button><ApprovalCard client={client} approvalId={approval.id} device={device} autoFocus /></>);
    expect(await screen.findByText("Bash: git push origin main")).toBeInTheDocument();
    // The card says a plain expiry; the prompt binding (gen, request, digest) is in its tooltip.
    const expiry = screen.getByTestId("approval-expiry");
    expect(expiry).toHaveTextContent(/^Expires in \d+ (h|min|s)/);
    expect(expiry.title).toMatch(/bound to this exact prompt · gen sess-123 · request [0-9a-f]{8} ·/);
    expect(expiry.title).toContain(`digest ${DIGEST.slice(0, 8)}`);
    const approve = screen.getByRole("button", { name: "Approve" });
    expect(approve).toHaveTextContent(shortcut);
    const otherTask = screen.getByRole("button", { name: "Another task" });
    otherTask.focus();
    fireEvent.keyDown(otherTask, { key: "Enter", [modifier]: true });
    expect(decide).not.toHaveBeenCalled();
    approve.focus();
    expect(fireEvent.keyDown(approve, { key: "Enter", [modifier]: true, shiftKey: true })).toBe(false);
    expect(fireEvent.keyDown(approve, { key: "Enter", [modifier]: true, repeat: true })).toBe(false);
    expect(decide).not.toHaveBeenCalled();
    fireEvent.keyDown(approve, { key: "Enter", [modifier]: true });
    expect(await screen.findByTestId("approval-done")).toHaveTextContent(`Approved on ${device}`);
    expect(decide).toHaveBeenCalledOnce();
    expect((await services.approvals.get(OWNER, approval.id)).decision).toBe("allow_once");
  });

  it("a losing surface keeps its choice next to the outcome: 'Already answered on …'", async () => {
    const approval = await raise();
    const client = createAgentsClient(gatewayTransport(services));
    render(<ApprovalCard client={client} approvalId={approval.id} device="mac" />);
    await screen.findByTestId("approval-card");
    expect(screen.getByRole("button", { name: "Approve" })).toHaveTextContent(/^Approve$/);
    await services.approvalDecisions.decide({ approvalId: approval.id, revision: 1, decision: "deny", actionDigest: DIGEST, sessionGeneration: approval.sessionGeneration, clientRequestId: "phone-req-1", actor: { kind: "human", via: "mobile_action", device: "iPhone" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    const conflict = await screen.findByTestId("approval-conflict");
    expect(conflict).toHaveTextContent("Already answered on iPhone: Denied");
    expect(conflict).toHaveTextContent("Your choice: Approved");
  });

  it("matches the scoped pending offer and keeps an inline decision bound to the displayed prompt", async () => {
    const approval = await raise();
    const client = createAgentsClient(gatewayTransport(services));
    const page = await client.inbox.list();
    const main = applyInboxPage({ ...emptyComputerInbox("main", "Main"), connection: "live" }, page.items, page.counts, Date.now(), true);
    const target = { runtimeSlot: "main", workspaceId: approval.workspaceId, tabId: approval.tabId };
    expect(approvalActions.pendingTerminalApproval([main], { ...target, runtimeSlot: "build" })).toBeNull();
    expect(approvalActions.pendingTerminalApproval([{ ...main, connection: "offline" }], target)).toBeNull();
    const item = approvalActions.pendingTerminalApproval([main], target);
    expect(item?.target).toMatchObject({ kind: "approval", approvalId: approval.id });
    await services.approvalDecisions.decide({
      approvalId: approval.id, revision: approval.revision, decision: "deny", actionDigest: DIGEST,
      sessionGeneration: approval.sessionGeneration, clientRequestId: "phone-req-inline",
      actor: { kind: "human", via: "mobile_action", device: "iPhone" },
    });
    await expect(approvalActions.approveOnce(client, approval, "studio")).rejects.toMatchObject({
      code: "stale_approval", approval: { id: approval.id, decision: "deny", decidedVia: "iPhone" },
    });
    const refreshed = await client.inbox.list();
    const answered = applyInboxPage(main, refreshed.items, refreshed.counts, Date.now(), true);
    expect(approvalActions.pendingTerminalApproval([answered], target)).toBeNull();
  });

  it("toasts only items that arrive live, never terminal ones (they have their own card), and clears when answered elsewhere", async () => {
    await services.inbox.upsert(OWNER, terminalItem("w1:old", { source: "watchdog", kind: "stalled", title: "already open" }));
    store = createAgentsInboxStore({ computers: [{ computerId: "main", name: "Main computer", client: createAgentsClient(gatewayTransport(services)) }] });
    store.start();
    const { result } = renderHook(() => useAgentToasts(store!));
    await waitFor(() => expect(store!.getSnapshot()[0]!.status).toBe("ready"));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(result.current.toasts).toHaveLength(0);
    await act(async () => { await services.inbox.upsert(OWNER, terminalItem("w1:t9")); });
    const approval = await act(async () => raise());
    await waitFor(() => expect(result.current.toasts.map((row) => row.item.source)).toEqual(["approval"]));
    expect(result.current.needsYou).toBe(3);
    await act(async () => {
      await services.approvalDecisions.decide({ approvalId: approval.id, revision: 1, decision: "allow_once", actionDigest: DIGEST, sessionGeneration: approval.sessionGeneration, clientRequestId: "elsewhere-1", actor: { kind: "human", via: "voice" } });
    });
    await waitFor(() => expect(result.current.toasts).toHaveLength(0));
  });
});

it("says how long an approval waits in plain words", () => {
  const now = Date.parse("2026-12-09T10:00:00.000Z");
  expect(expiryText("2026-12-10T07:42:00.000Z", now)).toBe("Expires in 21 h 42 min");
  expect(expiryText("2026-12-09T12:00:00.000Z", now)).toBe("Expires in 2 h");
  expect(expiryText("2026-12-09T10:12:30.000Z", now)).toBe("Expires in 12 min");
  expect(expiryText("2026-12-09T10:00:40.000Z", now)).toBe("Expires in 40 s");
});

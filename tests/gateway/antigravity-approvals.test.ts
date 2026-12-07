import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentThreadEventSchema, SUPERVISED_TOOL_APPROVAL_TTL_MS, type AgentThreadEvent } from "@matrix-os/contracts";
import {
  AntigravityApprovalUnavailableError,
  createAntigravityApprovalBroker,
} from "../../packages/gateway/src/coding-agents/antigravity-approvals.js";

const THREAD = "thread_019f8e9c1e8c7bedbd12eda826fd07";
const now = () => new Date("2026-12-07T00:00:00.000Z");
function ids() { let value = 0; return () => `evt_${++value}_agy`; }

afterEach(() => { vi.useRealTimers(); });

function setup(options: { ttlMs?: number; maxPending?: number } = {}) {
  const broker = createAntigravityApprovalBroker(options);
  const nextEventId = ids();
  const emitted: AgentThreadEvent[] = [];
  const controller = new AbortController();
  const ask = (kind: string | undefined = "execute", allowOnce = true, signal = controller.signal, commandLine?: string) =>
    broker.request({ threadId: THREAD, kind, allowOnce, signal, now, nextEventId, emit: events => { emitted.push(...events); },
      ...(commandLine === undefined ? {} : { commandLine }) });
  const requested = () => emitted.flatMap(event => event.type === "approval.requested" ? [event.approval] : []);
  const resolved = () => emitted.flatMap(event => event.type === "approval.resolved" ? [event.decision] : []);
  const submit = (decision: "approve" | "approve_for_session" | "decline" | "cancel", index = 0, overrides: { threadId?: string; correlationId?: string } = {}) => {
    const approval = requested()[index]!;
    return broker.submit({
      threadId: overrides.threadId ?? THREAD, approvalId: approval.approvalId, now, nextEventId,
      request: { decision, clientRequestId: "req_decide_1", correlationId: overrides.correlationId ?? approval.correlationId },
    });
  };
  return { broker, emitted, controller, ask, requested, resolved, submit };
}

describe("Antigravity Chat approvals", () => {
  it("turns a command permission into a canonical approval card with honest read-only copy", async () => {
    const { ask, requested } = setup();
    void ask("execute");

    const [approval] = requested();
    expect(approval).toMatchObject({
      threadId: THREAD, title: "Run command", actionKind: "command", risk: "medium",
      allowedDecisions: ["approve", "decline"], expiresAt: new Date(now().getTime() + SUPERVISED_TOOL_APPROVAL_TTL_MS).toISOString(),
    });
    expect(approval!.approvalId).toMatch(/^appr_agy_[a-f0-9]{32}$/);
    expect(approval!.correlationId).toMatch(/^corr_agy_[a-f0-9]{32}$/);
    // The card must not promise more than the sandbox allows: approved commands can read but never change files.
    expect(approval!.safeDescription).toMatch(/read-only/);
    expect(approval!.safeDescription).toMatch(/cannot change/);
    // The title must not borrow Claude's supervised-tool card, whose copy says the command runs on the computer.
    expect(approval!.title).not.toBe("Run a command");
  });

  it("uses Matrix-authored copy for edits and unknown kinds, and never offers approval when agy offers no once-option", () => {
    const { ask, requested } = setup();
    void ask("edit");
    void ask("mystery_kind");
    void ask("execute", false);

    expect(requested().map(approval => [approval.title, approval.actionKind])).toEqual([
      ["Change files", "file_change"], ["Use a tool", "other"], ["Run command", "command"],
    ]);
    expect(requested()[0]!.safeDescription).toMatch(/files stay unchanged/);
    expect(requested()[2]!.allowedDecisions).toEqual(["decline"]);
  });

  it("shows each command in its own card so several pending approvals can be told apart", () => {
    const { ask, requested } = setup();
    void ask("execute", true, undefined, "git status");
    void ask("execute", true, undefined, "  npm test -- --run  ");

    const [first, second] = requested();
    expect(first!.title).toBe("Run command");
    expect(first!.safeDescription).toContain("git status");
    expect(first!.preview).toEqual({ title: "Command", body: "git status", truncated: false });
    expect(second!.safeDescription).toContain("npm test -- --run");
    expect(second!.safeDescription).not.toBe(first!.safeDescription);
    // The read-only promise stays on every card.
    expect(second!.safeDescription).toMatch(/read-only/);
  });

  it("caps a long command preview and marks it truncated", () => {
    const { ask, requested } = setup();
    void ask("execute", true, undefined, `echo ${"a".repeat(400)}`);

    const [approval] = requested();
    expect(approval!.preview?.truncated).toBe(true);
    expect(approval!.preview!.body!.length).toBeLessThanOrEqual(200);
    expect(approval!.preview!.body!.endsWith("…")).toBe(true);
    expect(approval!.safeDescription).toContain(approval!.preview!.body!);
    AgentThreadEventSchema.parse({ type: "approval.requested", eventId: "evt_x_agy", threadId: THREAD, occurredAt: now().toISOString(), approval });
  });

  it("falls back to the generic command copy for private, credential-bearing, multi-line, or non-command previews", () => {
    const { ask, requested } = setup();
    void ask("execute", true, undefined, "cat /home/matrix/home/.ssh/id_rsa");
    void ask("execute", true, undefined, "curl -H 'Authorization: Bearer abcdefghijklmnop' example.com");
    void ask("execute", true, undefined, "ls\nrm -rf .");
    void ask("execute", true, undefined, "ls\u0007");
    void ask("edit", true, undefined, "ls");

    const generic = requested().map(approval => [approval.safeDescription, approval.preview]);
    expect(generic.slice(0, 4).every(([description, preview]) => preview === undefined && description === generic[0]![0])).toBe(true);
    expect(generic[0]![0]).toMatch(/^Antigravity wants to run a command\./);
    expect(generic[4]![1]).toBeUndefined();
    expect(generic[4]![0]).toMatch(/files stay unchanged/);
  });

  it("allows once on approve and refuses once on decline, recording the applied decision", async () => {
    const { ask, submit } = setup();
    const approved = ask();
    const approveEvents = submit("approve");
    expect(await approved).toBe("allow_once");
    expect(approveEvents.map(event => [event.type, event.type === "approval.resolved" ? event.decision : undefined]))
      .toEqual([["approval.resolved", "approve"], ["thread.status", undefined]]);
    approveEvents.forEach(event => AgentThreadEventSchema.parse(event));

    const declined = ask();
    expect(submit("decline", 1)[0]).toMatchObject({ type: "approval.resolved", decision: "decline" });
    expect(await declined).toBe("reject_once");
  });

  it("treats a session-wide approval as a decline, because standing grants are never offered", async () => {
    const { ask, submit } = setup();
    const pending = ask();
    expect(submit("approve_for_session")[0]).toMatchObject({ type: "approval.resolved", decision: "decline" });
    expect(await pending).toBe("reject_once");
  });

  it("refuses an approve when agy offered no once-option", async () => {
    const { ask, submit } = setup();
    const pending = ask("execute", false);
    expect(submit("approve")[0]).toMatchObject({ decision: "decline" });
    expect(await pending).toBe("reject_once");
  });

  it("rejects decisions for another thread, a wrong correlation, or an approval that is no longer pending", async () => {
    const { ask, submit } = setup();
    const pending = ask();
    expect(() => submit("approve", 0, { threadId: "thread_other" })).toThrow(AntigravityApprovalUnavailableError);
    expect(() => submit("approve", 0, { correlationId: "corr_agy_wrong" })).toThrow(AntigravityApprovalUnavailableError);
    submit("decline");
    await pending;
    expect(() => submit("approve")).toThrow(AntigravityApprovalUnavailableError);
  });

  it("expires an unanswered approval as a refusal and records it as cancelled", async () => {
    vi.useFakeTimers();
    const { ask, resolved, broker, submit } = setup({ ttlMs: 50 });
    const pending = ask();
    await vi.advanceTimersByTimeAsync(50);

    expect(await pending).toBe("reject_once");
    expect(resolved()).toEqual(["cancel"]);
    expect(broker.size).toBe(0);
    expect(() => submit("approve")).toThrow(AntigravityApprovalUnavailableError);
  });

  it("never waits longer than the supervised approval timeout", async () => {
    vi.useFakeTimers();
    const { ask, requested } = setup({ ttlMs: 24 * 60 * 60_000 });
    const pending = ask();
    expect(requested()[0]!.expiresAt).toBe(new Date(now().getTime() + SUPERVISED_TOOL_APPROVAL_TTL_MS).toISOString());
    await vi.advanceTimersByTimeAsync(SUPERVISED_TOOL_APPROVAL_TTL_MS);
    expect(await pending).toBe("reject_once");
  });

  it("withdraws an undecided approval when the turn ends or is cancelled", async () => {
    const { ask, controller, resolved, broker } = setup();
    const pending = ask();
    controller.abort();

    expect(await pending).toBe("cancelled");
    expect(resolved()).toEqual(["cancel"]);
    expect(broker.size).toBe(0);
  });

  it("refuses without asking when the turn has already ended", async () => {
    const { ask, requested } = setup();
    const controller = new AbortController();
    controller.abort();
    expect(await ask("execute", true, controller.signal)).toBe("cancelled");
    expect(requested()).toEqual([]);
  });

  it("bounds pending approvals and refuses requests over the cap without showing a card", async () => {
    const { ask, requested, broker } = setup({ maxPending: 2 });
    void ask();
    void ask();
    expect(await ask()).toBe("reject_once");
    expect(requested()).toHaveLength(2);
    expect(broker.size).toBe(2);
  });
});

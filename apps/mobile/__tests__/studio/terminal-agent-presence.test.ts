import { EMPTY_TERMINAL_EVENTS_STATE, reduceTerminalEvents } from "@matrix-os/ui/terminal-agents";
import { mergeInbox, type StudioComputer, type StudioSession, type SummaryState } from "@matrix-os/contracts/mobile";

import { mergeTerminalAgentPresence } from "@/lib/studio/terminal-agent-presence";

const now = 1_000;
const ref = { workspaceId: `tws_${"1".repeat(32)}`, tabId: `tt_${"2".repeat(32)}` };
const id = `${ref.workspaceId}:${ref.tabId}`;
const computer: StudioComputer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/alice" };
const session: StudioSession = { id, computerId: computer.id, kind: "terminal", name: "Investigate tests", status: "working", revision: 3 };
const inventory: SummaryState = { kind: "ok", summary: { computerId: computer.id, running: 1, needsYou: 0, sessions: [session], asOf: now } };
const inbox = mergeInbox([computer], { [computer.id]: { kind: "ok", complete: true, items: [], asOf: now } }, now);

function snapshot(agentFacts?: unknown) {
  return reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, {
    type: "snapshot", seq: 1,
    tabs: [{ ref, name: session.name, cwd: "/workspace", state: "live", ...(agentFacts === undefined ? {} : { agentFacts }) }],
  });
}

function presence(events: ReturnType<typeof snapshot>, merged = inbox) {
  return mergeTerminalAgentPresence([computer], { [computer.id]: inventory }, { [computer.id]: events }, merged, now);
}

describe("Native terminal agent presence (ENG-757)", () => {
  it("keeps inventory on an older gateway and shows a plain shell as Idle when live facts arrive", () => {
    expect(presence(snapshot()).states[computer.id]).toBe(inventory);
    const live = snapshot({ observedAtMs: null });
    expect(presence(live).states[computer.id]).toMatchObject({ summary: { running: 0, sessions: [{ id, status: "idle", revision: 3 }] } });
    expect(presence({ ...live, connected: false }).states[computer.id]).toBe(inventory);
  });

  it("updates Studio and opens blockers through their terminal, then removes the row on the next working event", () => {
    const blocked = reduceTerminalEvents(snapshot({ observedAtMs: null }), {
      type: "event", seq: 2, event: { kind: "agent", ref, facts: { observedAtMs: null, report: { app: "codex", state: "blocked", kind: "permission", atMs: now } } },
    });
    const result = presence(blocked);
    expect(result.states[computer.id]).toMatchObject({ summary: { needsYou: 1, sessions: [{ id, agent: "codex", status: "needs_you" }] } });
    expect(result.inbox.needsYou).toEqual([expect.objectContaining({ sessionRef: id, computerId: computer.id, kind: "terminal.permission", state: "needs_you" })]);
    expect(result.inbox.needsYou[0]?.approval).toBeUndefined();
    expect(presence(blocked, { ...inbox, needsYou: [{ ...result.inbox.needsYou[0]!, id: "existing-approval", source: "agents" }] }).inbox.needsYou.map((row) => row.id)).toEqual(["existing-approval"]);
    const resumed = reduceTerminalEvents(blocked, {
      type: "event", seq: 3, event: { kind: "agent", ref, facts: { observedAtMs: null, report: { app: "codex", state: "working", atMs: now } } },
    });
    expect(presence(resumed).states[computer.id]).toMatchObject({ summary: { needsYou: 0, running: 1 } });
    expect(presence(resumed).inbox).toBe(inbox);
  });

  it("keeps last known terminal attention on disconnect, with no age when the report was untimed", () => {
    const stream = snapshot({ observedAtMs: null, report: { app: "codex", state: "blocked", kind: "question", atMs: null } });
    const result = presence({ ...stream, connected: false });
    expect(result.states[computer.id]).toBe(inventory);
    expect(result.inbox.needsYou).toEqual([expect.objectContaining({ sessionRef: id, createdAt: 0, preview: "Last known status" })]);
  });

  it("keeps a failed exit in Needs you and a successful exit out of it", () => {
    const live = snapshot({ observedAtMs: null });
    const finish = (exitCode: number) => reduceTerminalEvents(live, { type: "event", seq: 2, event: { kind: "finished", ref, exitCode } });
    expect(presence(finish(1)).inbox.needsYou).toEqual([expect.objectContaining({ sessionRef: id, state: "failed" })]);
    expect(presence(finish(0)).inbox.needsYou).toEqual([]);
  });
});

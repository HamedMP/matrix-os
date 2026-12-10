// Detects: one slow viewer (a background tab, a phone on a bad link) making the
// gateway buffer a terminal's output without bound, or a recovering viewer
// getting a stale backlog instead of a fresh screen (spec 2772 agent-status S7, P7;
// Herdr's per-stream credit). WS-1's acceptance cases are named in each test.
import { describe, expect, it } from "vitest";
import { createTerminalCreditRelay, TERMINAL_CREDIT_DEFAULTS } from "../../packages/gateway/src/terminal/credit-relay.js";

const ref = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };
const KIB = 1024;
const MIB = 1024 * KIB;

function harness(limits: Partial<typeof TERMINAL_CREDIT_DEFAULTS> = {}) {
  const sent: Array<Record<string, unknown>> = [];
  const resyncs: string[] = [];
  let seq = 0;
  const relay = createTerminalCreditRelay({
    ...limits,
    send: (frame) => { sent.push(frame as Record<string, unknown>); },
    resync: (reason) => { resyncs.push(reason); },
  });
  const output = (bytes: number, char = "x") => relay.forward({ type: "output", terminalRef: ref, revision: 1, seq: seq++, data: char.repeat(bytes) });
  const outputs = () => sent.filter((frame) => frame.type === "output");
  const lastEnd = () => outputs().at(-1)?.end as number;
  const ack = (consumed: number, overrides: Partial<{ attachment: string; generation: number }> = {}) => relay.ack({
    attachment: relay.offer().attachment, generation: relay.generation(), consumed, ...overrides,
  });
  return { relay, sent, resyncs, output, outputs, lastEnd, ack };
}

describe("terminal credit relay", () => {
  it("offers a unique attachment with the negotiated limits", () => {
    const a = harness().relay.offer();
    const b = harness().relay.offer();
    expect(a).toMatchObject({ window: 256 * KIB, bufferBytes: MIB, repaintAfterBytes: 4 * MIB });
    expect(a.attachment).not.toBe(b.attachment);
    expect(a.attachment).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });

  it("stops at the 256 KiB window, checking credit before each frame, and stamps cumulative ends", () => {
    const h = harness();
    for (let index = 0; index < 5; index += 1) h.output(64 * KIB);
    expect(h.outputs()).toHaveLength(4);
    expect(h.lastEnd()).toBe(256 * KIB);
    expect(h.relay.state()).toMatchObject({ outstanding: 256 * KIB, held: 64 * KIB });
  });

  it("charges UTF-8 bytes, including multibyte output split across frames", () => {
    const h = harness();
    h.output(1, "é");
    h.output(1, "😀");
    expect(h.outputs().map((frame) => frame.end)).toEqual([2, 6]);
  });

  it("a cumulative ack releases held output exactly once; duplicate and stale acks add nothing", () => {
    const h = harness();
    for (let index = 0; index < 6; index += 1) h.output(64 * KIB);
    expect(h.outputs()).toHaveLength(4);
    h.ack(64 * KIB);
    expect(h.outputs()).toHaveLength(5);
    // Duplicate ACK of frame A while B is still outstanding.
    h.ack(64 * KIB);
    h.ack(32 * KIB);
    expect(h.outputs()).toHaveLength(5);
    expect(h.relay.state().outstanding).toBe(256 * KIB);
    // An ack beyond what was sent is rejected, not clamped.
    h.ack(10 * MIB);
    expect(h.relay.state().outstanding).toBe(256 * KIB);
    h.ack(320 * KIB);
    expect(h.relay.state()).toMatchObject({ outstanding: 64 * KIB, held: 0 });
    expect(h.outputs()).toHaveLength(6);
    expect(new Set(h.outputs().map((frame) => frame.seq)).size).toBe(6);
  });

  it("sends independent control frames at once while output is held; replay and exit stay ordered", () => {
    const h = harness();
    for (let index = 0; index < 5; index += 1) h.output(64 * KIB);
    h.relay.forward({ type: "canonical-size", terminalRef: ref, revision: 1, canonicalSize: { cols: 90, rows: 30 } });
    h.relay.forward({ type: "scroll-state", terminalRef: ref, revision: 1, state: null });
    h.relay.forward({ type: "pong", terminalRef: ref, revision: 1 });
    expect(h.sent.slice(-3).map((frame) => frame.type)).toEqual(["canonical-size", "scroll-state", "pong"]);
    h.relay.forward({ type: "replay-end", terminalRef: ref, revision: 1, nextSeq: 9 });
    expect(h.sent.at(-1)?.type).toBe("pong");
    h.ack(256 * KIB);
    expect(h.sent.slice(-2).map((frame) => frame.type)).toEqual(["output", "replay-end"]);
  });

  it("caps held items, not only bytes: many tiny frames overflow into a resync", () => {
    const h = harness();
    h.output(256 * KIB);
    for (let index = 0; index < 5_000; index += 1) h.output(1);
    expect(h.relay.state().overflowed).toBe(true);
    expect(h.relay.state().held).toBe(0);
  });

  it("ignores acks for another attachment or an earlier generation", () => {
    const h = harness();
    for (let index = 0; index < 5; index += 1) h.output(64 * KIB);
    h.ack(256 * KIB, { attachment: "someone-else-000" });
    h.ack(256 * KIB, { generation: h.relay.generation() - 1 });
    expect(h.outputs()).toHaveLength(4);
  });

  it("buffers up to 1 MiB and replays it in order once the viewer catches up", () => {
    const h = harness();
    for (let index = 0; index < 4 + 16; index += 1) h.output(64 * KIB);
    expect(h.relay.state()).toMatchObject({ held: MIB, overflowed: false });
    for (let acked = 256 * KIB; h.relay.state().held > 0; acked += 256 * KIB) h.ack(acked);
    expect(h.outputs().map((frame) => frame.seq)).toEqual(Array.from({ length: 20 }, (_, index) => index));
    expect(h.resyncs).toEqual([]);
  });

  it("past the 1 MiB buffer (recovering before 4 MiB) resyncs from an authoritative screen, never the partial backlog", () => {
    const h = harness();
    for (let index = 0; index < 4 + 16 + 8; index += 1) h.output(64 * KIB);
    expect(h.relay.state()).toMatchObject({ held: 0, overflowed: true, behind: MIB + 8 * 64 * KIB });
    const before = h.outputs().length;
    h.ack(256 * KIB);
    expect(h.resyncs).toEqual(["history-unavailable"]);
    expect(h.outputs()).toHaveLength(before);
  });

  it("uses Herdr's strict threshold: exactly 4 MiB behind is history-unavailable, 4 MiB + 1 is behind", () => {
    const exact = harness({ bufferBytes: 0 });
    exact.output(256 * KIB);
    exact.output(4 * MIB - 4 * 64 * KIB);
    for (let index = 0; index < 4; index += 1) exact.output(64 * KIB);
    expect(exact.relay.state().behind).toBe(4 * MIB);
    exact.ack(256 * KIB);
    expect(exact.resyncs).toEqual(["history-unavailable"]);

    const over = harness({ bufferBytes: 0 });
    over.output(256 * KIB);
    over.output(4 * MIB - 4 * 64 * KIB);
    for (let index = 0; index < 4; index += 1) over.output(64 * KIB);
    over.output(1);
    over.ack(256 * KIB);
    expect(over.resyncs).toEqual(["behind"]);
  });

  it("starts a new generation on resync: old acks are ignored, output flows with fresh credit", () => {
    const h = harness({ bufferBytes: 0 });
    h.output(256 * KIB);
    h.output(64 * KIB);
    h.ack(256 * KIB);
    expect(h.resyncs).toHaveLength(1);
    const generation = h.relay.beginGeneration();
    expect(generation).toBe(1);
    h.relay.forward({ type: "replay-start", terminalRef: ref, revision: 1, fromSeq: 0 });
    h.output(10);
    expect(h.outputs().at(-1)).toMatchObject({ end: 10 });
    h.ack(256 * KIB, { generation: 0 });
    expect(h.relay.state().outstanding).toBe(10);
  });

  it("an exit still reaches a stalled viewer, after the output it already holds", () => {
    const h = harness();
    for (let index = 0; index < 5; index += 1) h.output(64 * KIB);
    h.relay.forward({ type: "exit", terminalRef: ref, revision: 2, exitCode: 0 });
    expect(h.sent.at(-1)?.type).toBe("output");
    h.ack(256 * KIB);
    expect(h.sent.at(-1)).toMatchObject({ type: "exit" });
  });

  it("an exit during overflow is sent at once (no screen to resync)", () => {
    const h = harness({ bufferBytes: 0 });
    h.output(256 * KIB);
    h.output(64 * KIB);
    h.relay.forward({ type: "exit", terminalRef: ref, revision: 2, exitCode: 0 });
    expect(h.sent.at(-1)).toMatchObject({ type: "exit" });
  });
});

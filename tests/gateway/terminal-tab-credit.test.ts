// Detects: a stalled viewer delaying another viewer or the writer, stale bytes
// reaching a viewer after its fresh screen, or credit acks reaching the
// terminal as input (spec 2772 P7, WS-1's two-viewer fixture).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTerminalLiveOwnership } from "../../packages/gateway/src/terminal-live-ownership.js";
import { createTerminalTabSession } from "../../packages/gateway/src/terminal/tab-session.js";

const OWNER = "user_owner";
const REF = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };
const KIB = 1024;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

type Handlers = { onFrame(frame: unknown): void; onClose(): void; onError(error: Error): void; fromSeq: number };

async function viewer(ownership: ReturnType<typeof createTerminalLiveOwnership>, homePath: string, credit: boolean, incarnation: string | undefined = "inc_1") {
  const admissions = vi.fn((_o: string, _w: string, _a: string, run: () => Promise<unknown>) => run());
  const streams: Array<{ send: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> = [];
  const attach = vi.fn((_input: Handlers) => {
    const stream = { send: vi.fn(), close: vi.fn() };
    streams.push(stream);
    return stream;
  });
  const sink = { send: vi.fn(), close: vi.fn() };
  const session = createTerminalTabSession({
    homePath,
    terminalWorkspaceRuntime: { listWorkspaces: async () => [{ id: REF.workspaceId, tabs: [{ id: REF.tabId, accessScope: "owner", ...(incarnation ? { incarnation } : {}) }] }], attach } as never,
    terminalLiveOwnership: ownership,
    workspaceSessionRuntimeBridge: { consumeSessionAttachment: vi.fn() } as never,
    terminalRuntimeOwnerIds: [OWNER],
    chatRepository: null,
    terminalWorkspaceProjectAdmission: { withWorkspace: admissions } as never,
    telemetry: { attachRequest: vi.fn(), inputOverflow: vi.fn(), runtimeError: vi.fn(), close: vi.fn() },
    logBestEffortFailure: vi.fn(),
    logUnexpectedWsSendFailure: vi.fn(),
  }, {
    principal: { userId: OWNER, source: "jwt" }, terminalRef: REF, client: "browser",
    cols: 80, rows: 24, fromSeq: 0, binaryInput: false, nativeScroll: false, credit,
  }, sink);
  cleanup.push(async () => session.close());
  await vi.waitFor(() => expect(attach).toHaveBeenCalled());
  const emit = (index: number, type: string, extra: object = {}) => attach.mock.calls[index]![0].onFrame({ type, terminalRef: REF, revision: 1, ...extra });
  const frames = () => sink.send.mock.calls.map(([frame]) => frame as Record<string, unknown>);
  const offer = () => frames().find((frame) => frame.type === "attached")?.credit as { attachment: string } | undefined;
  return { session, attach, streams, sink, emit, frames, offer, admissions };
}

async function fixture() {
  const homePath = await mkdtemp(join(tmpdir(), "tab-credit-"));
  const ownership = createTerminalLiveOwnership();
  cleanup.push(async () => { ownership.close(); await rm(homePath, { recursive: true, force: true }); });
  return { make: (credit = true, incarnation?: string) => viewer(ownership, homePath, credit, incarnation) };
}

const chunk = "x".repeat(64 * KIB);
const outputs = (frames: Array<Record<string, unknown>>) => frames.filter((frame) => frame.type === "output");

describe("terminal tab credit (credit-v1)", () => {
  it("negotiates by keeping the capability array and adding the offer", async () => {
    const v = await (await fixture()).make();
    v.emit(0, "attached", { canonicalSize: { cols: 80, rows: 24 }, nextSeq: 0, capabilities: ["binary-input-v1"] });
    const attached = v.frames().find((frame) => frame.type === "attached")!;
    expect(attached.capabilities).toEqual(["credit-v1"]);
    expect(attached.credit).toMatchObject({ window: 256 * KIB, bufferBytes: 1024 * KIB, repaintAfterBytes: 4096 * KIB });
  });

  it("an old client gets today's stream: no capability, no offer, no ends, nothing held", async () => {
    const v = await (await fixture()).make(false);
    v.emit(0, "attached", { canonicalSize: { cols: 80, rows: 24 }, nextSeq: 0 });
    for (let seq = 0; seq < 10; seq += 1) v.emit(0, "output", { seq, data: chunk });
    expect(v.frames().find((frame) => frame.type === "attached")?.credit).toBeUndefined();
    expect(outputs(v.frames())).toHaveLength(10);
    expect(outputs(v.frames())[0]!.end).toBeUndefined();
  });

  it("a stalled viewer never holds back a draining one, and acks never reach the terminal", async () => {
    const f = await fixture();
    const stalled = await f.make();
    const draining = await f.make();
    for (const v of [stalled, draining]) v.emit(0, "attached", { canonicalSize: { cols: 80, rows: 24 }, nextSeq: 0 });
    for (let seq = 0; seq < 12; seq += 1) {
      for (const v of [stalled, draining]) v.emit(0, "output", { seq, data: chunk });
      const delivered = outputs(draining.frames()).at(-1)!;
      draining.session.receive({ type: "credit", terminalRef: REF, attachment: draining.offer()!.attachment, generation: 0, consumed: delivered.end as number });
    }
    expect(outputs(stalled.frames())).toHaveLength(4);
    expect(outputs(draining.frames())).toHaveLength(12);
    draining.session.receive({ type: "input", terminalRef: REF, data: "ls\n" });
    await vi.waitFor(() => expect(draining.streams[0]!.send).toHaveBeenCalled());
    expect(draining.streams[0]!.send.mock.calls.every(([frame]) => (frame as { type: string }).type !== "credit")).toBe(true);
  });

  it("past the buffer it resyncs: new runtime stream from the live tail, old frames dropped, input goes to the new stream", async () => {
    const v = await (await fixture()).make();
    v.emit(0, "attached", { canonicalSize: { cols: 80, rows: 24 }, nextSeq: 0 });
    for (let seq = 0; seq < 4 + 16 + 1; seq += 1) v.emit(0, "output", { seq, data: chunk });
    v.session.receive({ type: "resize", terminalRef: REF, size: { cols: 100, rows: 30 }, mode: "soft" });
    await vi.waitFor(() => expect(v.streams[0]!.send).toHaveBeenCalled());
    const admittedBefore = v.admissions.mock.calls.length;
    v.session.receive({ type: "credit", terminalRef: REF, attachment: v.offer()!.attachment, generation: 0, consumed: 256 * KIB });
    // Admitted again, and bound to the program this viewer attached to.
    await vi.waitFor(() => expect(v.attach).toHaveBeenCalledTimes(2));
    expect(v.admissions).toHaveBeenCalledTimes(admittedBefore + 1);
    expect(v.attach.mock.calls[1]![0]).toMatchObject({ fromSeq: Number.MAX_SAFE_INTEGER, size: { cols: 100, rows: 30 }, expectedIncarnation: "inc_1" });
    expect(v.streams[0]!.close).toHaveBeenCalled();

    v.emit(0, "output", { seq: 99, data: "stale" });
    v.emit(1, "attached", { canonicalSize: { cols: 100, rows: 30 }, nextSeq: 500 });
    v.emit(1, "replay-start", { fromSeq: 500 });
    v.emit(1, "snapshot", { canonicalSize: { cols: 100, rows: 30 }, seq: 499, ansi: "screen", viewport: { top: 0, rows: 30 } });
    v.emit(1, "replay-end", { nextSeq: 500 });
    v.emit(1, "output", { seq: 500, data: "fresh" });
    const after = v.frames().slice(v.frames().findIndex((frame) => frame.type === "resync"));
    expect(after.map((frame) => frame.type)).toEqual(["resync", "replay-start", "snapshot", "replay-end", "output"]);
    expect(after[0]).toMatchObject({ generation: 1, reason: "history-unavailable" });
    expect(after.at(-1)).toMatchObject({ data: "fresh", end: 5 });
    expect(v.frames().some((frame) => frame.data === "stale")).toBe(false);

    v.session.receive({ type: "input", terminalRef: REF, data: "q" });
    await vi.waitFor(() => expect(v.streams[1]!.send).toHaveBeenCalled());
    expect(v.sink.close).not.toHaveBeenCalled();
  });

  it("a credit viewer's first stream already names the incarnation a resync will use", async () => {
    const v = await (await fixture()).make();
    expect(v.attach.mock.calls[0]![0]).toMatchObject({ expectedIncarnation: "inc_1" });
    const legacy = await (await fixture()).make(false);
    expect(legacy.attach.mock.calls[0]![0]).not.toHaveProperty("expectedIncarnation");
  });

  it("a replacement that ends its replay without a snapshot fails instead of streaming onto a stale screen", async () => {
    const v = await (await fixture()).make();
    v.emit(0, "attached", { canonicalSize: { cols: 80, rows: 24 }, nextSeq: 0 });
    for (let seq = 0; seq < 4 + 16 + 1; seq += 1) v.emit(0, "output", { seq, data: chunk });
    v.session.receive({ type: "credit", terminalRef: REF, attachment: v.offer()!.attachment, generation: 0, consumed: 256 * KIB });
    await vi.waitFor(() => expect(v.attach).toHaveBeenCalledTimes(2));
    v.emit(1, "attached", { canonicalSize: { cols: 80, rows: 24 }, nextSeq: 500 });
    v.emit(1, "replay-start", { fromSeq: 500 });
    v.emit(1, "replay-end", { nextSeq: 500, toSeq: null });
    v.emit(1, "output", { seq: 500, data: "after" });
    expect(v.sink.close).toHaveBeenCalled();
    expect(v.frames().at(-1)).toMatchObject({ type: "error", code: "runtime_unavailable" });
    expect(v.frames().some((frame) => frame.type === "replay-end" || frame.data === "after")).toBe(false);
  });

  it("without the tab's incarnation it never resyncs blind: the viewer reconnects instead", async () => {
    const v = await (await fixture()).make(true, "");
    v.emit(0, "attached", { canonicalSize: { cols: 80, rows: 24 }, nextSeq: 0 });
    for (let seq = 0; seq < 4 + 16 + 1; seq += 1) v.emit(0, "output", { seq, data: chunk });
    v.session.receive({ type: "credit", terminalRef: REF, attachment: v.offer()!.attachment, generation: 0, consumed: 256 * KIB });
    expect(v.attach).toHaveBeenCalledTimes(1);
    expect(v.sink.close).toHaveBeenCalled();
    expect(v.frames().at(-1)).toMatchObject({ type: "error", code: "runtime_unavailable" });
  });
});

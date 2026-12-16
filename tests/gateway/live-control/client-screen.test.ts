import { describe, expect, it, vi } from "vitest";
import { LiveControlClientFrameSchema, LiveControlServerFrameSchema, type LiveControlServerFrame } from "../../../packages/contracts/src/live-control.js";
import { createClientScreen } from "../../../packages/gateway/src/live-control/client-screen.js";
import { createLiveControlRuntime } from "../../../packages/gateway/src/live-control/runtime.js";
import { LiveScreenError } from "../../../packages/gateway/src/live-control/screen.js";

// Outcome: when the owner's Mac is the screen, the brain reads and acts through
// the owner's own client, waits only so long, and treats the answers as data.
function setup(timeoutMs = 200) {
  const sent: LiveControlServerFrame[] = [];
  const screen = createClientScreen({ send: (frame) => { sent.push(LiveControlServerFrameSchema.parse(frame)); }, timeoutMs });
  const signal = new AbortController().signal;
  const answer = (frame: unknown) => screen.receive(LiveControlClientFrameSchema.parse(frame));
  const lastRequest = () => (sent.at(-1) as { requestId: string }).requestId;
  return { screen, sent, signal, answer, lastRequest };
}
const READING = { id: "r7", title: "Notes", elements: [{ index: 0, role: "button", name: "New Note" }, { index: 1, role: "checkbox", name: "Done", state: "unchecked" }] };

describe("a screen the owner's client runs", () => {
  it("asks the client to read the screen and returns what it sent", async () => {
    const s = setup();
    const reading = s.screen.observe(s.signal);
    await vi.waitFor(() => expect(s.sent).toHaveLength(1));
    expect(s.sent[0]).toMatchObject({ type: "screen.observe" });
    s.answer({ type: "screen.reading", requestId: s.lastRequest(), reading: READING });
    await expect(reading).resolves.toEqual(READING);
  });

  it("sends one command with the reading and element it was planned on, and reports the client's refusal", async () => {
    const s = setup();
    const done = s.screen.execute({ kind: "click", element: 0 }, { readingId: "r7", element: READING.elements[0] }, s.signal);
    await vi.waitFor(() => expect(s.sent).toHaveLength(1));
    expect(s.sent[0]).toMatchObject({ type: "screen.execute", readingId: "r7", command: { kind: "click", element: 0 }, element: { name: "New Note" } });
    s.answer({ type: "screen.result", requestId: s.lastRequest(), ok: true });
    await expect(done).resolves.toBeUndefined();

    const stale = s.screen.execute({ kind: "click", element: 0 }, { readingId: "r7", element: READING.elements[0] }, s.signal);
    await vi.waitFor(() => expect(s.sent).toHaveLength(2));
    s.answer({ type: "screen.failed", requestId: s.lastRequest(), code: "screen_changed" });
    await expect(stale).rejects.toMatchObject({ code: "screen_changed" });
  });

  it("gives up when the client does not answer, and ignores answers nobody asked for", async () => {
    const s = setup(40);
    s.answer({ type: "screen.result", requestId: "sr_made_up", ok: true });
    const reading = s.screen.observe(s.signal);
    await expect(reading).rejects.toBeInstanceOf(LiveScreenError);
    await expect(reading).rejects.toMatchObject({ code: "unavailable" });
    // The late answer to the timed-out request changes nothing.
    s.answer({ type: "screen.reading", requestId: s.lastRequest(), reading: READING });
    const again = s.screen.observe(s.signal);
    await vi.waitFor(() => expect(s.sent).toHaveLength(2));
    s.answer({ type: "screen.reading", requestId: s.lastRequest(), reading: READING });
    await expect(again).resolves.toMatchObject({ id: "r7" });
  });

  it("fails every waiting request when the session closes", async () => {
    const s = setup(5000);
    const reading = s.screen.observe(s.signal);
    await vi.waitFor(() => expect(s.sent).toHaveLength(1));
    await s.screen.close();
    await expect(reading).rejects.toMatchObject({ code: "unavailable" });
    await expect(s.screen.observe(s.signal)).rejects.toMatchObject({ code: "unavailable" });
  });

  it.each([
    { type: "screen.reading", requestId: "sr_1", reading: { ...READING, elements: [{ index: 0, role: "textbox", name: "Password", value: "hunter2" }] } },
    { type: "screen.reading", requestId: "sr_1", reading: { ...READING, elements: Array.from({ length: 101 }, (_, index) => ({ index, role: "button", name: "x" })) } },
    { type: "screen.failed", requestId: "sr_1", code: "EACCES /Users/someone/secret" },
    { type: "screen.result", requestId: "sr_1", ok: false },
  ])("the contract refuses client answer %#", (frame) => {
    expect(LiveControlClientFrameSchema.safeParse(frame).success).toBe(false);
  });
});

describe("choosing the screen", () => {
  const model = async () => ({ sendAudio() {}, sendText() {}, sendToolResult() {}, close() {} });
  it("drives the owner's Mac through their client when the session asks for it, not the browser on this computer", async () => {
    const broker = { openRun: vi.fn(), execute: vi.fn() };
    const runtime = createLiveControlRuntime({ enabled: true, ownerId: "owner", connectModel: model, broker: broker as never, listApps: async () => [] });
    expect(runtime.capabilities()).toEqual({ status: "ready", screens: ["matrix_browser", "mac"] });
    const frames: LiveControlServerFrame[] = [];
    const session = await runtime.open({ send: (frame) => frames.push(frame), screen: "mac" });
    await session!.start();
    session!.receive({ type: "text", text: "what is on screen" });
    await vi.waitFor(() => expect(frames.some((frame) => frame.type === "screen.observe")).toBe(true));
    expect(broker.openRun).not.toHaveBeenCalled();
    await runtime.close();
  });
});

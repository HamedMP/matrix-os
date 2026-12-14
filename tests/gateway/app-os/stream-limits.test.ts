import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_OS_GATEWAY_TIMEOUT_MS, APP_OS_REAUTHORIZE_MS, APP_OS_STREAMS_PER_DOCUMENT, type AppOsFailure } from "@matrix-os/contracts/app-os";
import { REF, appOsHarness, cleanupHarness, needsApproval } from "./stream-harness.js";

// Fault detected: work that outlives what the stream limits count, so that an app can pile it up.
type Harness = Awaited<ReturnType<typeof appOsHarness>>;
type Allowed = { ok: true; app: { identity: string }; scope: "terminal.control" };
const allowed: Allowed = { ok: true, app: { identity: "my-terminal" }, scope: "terminal.control" };
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); });
afterEach(async () => { vi.useRealTimers(); await cleanupHarness(); });
/** Also lets the file reads of an attach finish, which no fake timer drives. */
async function pass(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => { setImmediate(resolve); });
}
/** An attach reads files, so how long it takes is not for a fake timer to say. */
const until = (check: () => void) => vi.waitFor(check, { interval: 0 });

describe("the time to open a terminal", () => {
  it("is 30 s from the app's request until the app has its lease, also when the stream opened in between", async () => {
    const h = await appOsHarness();
    // The runtime never ends its replay.
    h.runtime.attach.mockImplementation((input: never) => {
      const { onFrame } = input as { onFrame(frame: unknown): void };
      queueMicrotask(() => { onFrame({ type: "attached", terminalRef: REF, revision: 1, canonicalSize: { cols: 80, rows: 24 }, nextSeq: 0 }); });
      return { send: vi.fn(), close: vi.fn() };
    });
    let list = () => {};
    const workspaces = await h.listWorkspaces();
    h.listWorkspaces.mockImplementationOnce(() => new Promise((resolve) => { list = () => { resolve(workspaces); }; }));
    const peer = await h.connect();
    peer.open("t");
    await pass(20_000);
    list();
    await until(() => expect(peer.has("opened", "t")).toBe(true));
    peer.type("t", "waiting");
    await pass(APP_OS_GATEWAY_TIMEOUT_MS - 20_000 - 1);
    expect(peer.closedWith("t")).toEqual([]);
    await pass(1);
    expect(peer.closedWith("t")).toEqual(["unavailable"]);
    expect(h.ownership.attachedViewerCount()).toBe(0);
  });

  it("ends once the app has its lease, which it is told after the fact", async () => {
    const h = await appOsHarness();
    const peer = await h.connect();
    peer.open("t");
    const roles = () => peer.of("t").flatMap((frame) => frame.type === "event" && (frame.event as { type: string }).type === "attached"
      ? [(frame.event as { ownership: string }).ownership] : []);
    await until(() => expect(roles()).toEqual(["observer", "writer"]));
    for (let sent = 0; sent < 2 * APP_OS_GATEWAY_TIMEOUT_MS; sent += 10_000) { await pass(10_000); peer.send({ type: "ping" }); }
    expect(peer.closedWith("t")).toEqual([]);
  });
});

describe("the checks of one stream", () => {
  async function opened(h: Harness) {
    const peer = await h.connect();
    peer.open("t");
    await until(() => expect(h.ownership.attachedViewerCount()).toBe(1));
    h.authorize.mockClear();
    return peer;
  }

  it("run at most two at a time, and a burst of grant changes needs one more after them", async () => {
    const h = await appOsHarness();
    const peer = await opened(h);
    const answers: Array<(answer: Allowed | AppOsFailure) => void> = [];
    h.authorize.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    for (let change = 0; change < 100; change++) h.grantsChanged();
    await pass();
    expect(answers).toHaveLength(2);
    peer.type("t", "held");
    // Both started before the last change, so neither decides.
    answers[0]!(allowed);
    answers[1]!(allowed);
    await pass();
    expect(h.attachments[0]!.sent).toEqual([]);
    expect(answers).toHaveLength(3);
    answers[2]!(needsApproval());
    await pass();
    expect(peer.closedWith("t")).toEqual(["denied"]);
    expect(h.attachments[0]!.sent).toEqual([]);
  });

  it("fail closed 5 s after the first unanswered change, also while the last one has not started", async () => {
    const h = await appOsHarness();
    const peer = await opened(h);
    h.authorize.mockReturnValue(new Promise(() => {}));
    for (let change = 0; change < 5; change++) h.grantsChanged();
    await pass(APP_OS_REAUTHORIZE_MS - 1);
    expect(peer.closedWith("t")).toEqual([]);
    h.grantsChanged();
    await pass(1);
    expect(peer.closedWith("t")).toEqual(["unavailable"]);
    expect(h.authorize).toHaveBeenCalledTimes(2);
  });

  it("are not started late: one whose 5 s passed while it waited asks nothing", async () => {
    const h = await appOsHarness();
    const peer = await opened(h);
    const answers: Array<(answer: Allowed) => void> = [];
    h.authorize.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    for (let change = 0; change < 3; change++) h.grantsChanged();
    await pass();
    // The event loop was busy, so no timer has run yet.
    vi.setSystemTime(Date.now() + APP_OS_REAUTHORIZE_MS);
    answers[0]!(allowed);
    await pass();
    expect(h.authorize).toHaveBeenCalledTimes(2);
    expect(peer.closedWith("t")).toEqual(["unavailable"]);
  });

  it("count until the moment they are used: a change just before lets nothing through", async () => {
    for (let turns = 0; turns < 40; turns++) {
      /** How much had got through at the moment of the change. */
      const change = async (h: Harness, through: () => number) => {
        for (let turn = 0; turn < turns; turn++) await Promise.resolve();
        h.authorize.mockResolvedValue(needsApproval());
        h.grantsChanged();
        return through();
      };
      const typing = await appOsHarness();
      (await opened(typing)).type("t", "x");
      const sent = await change(typing, () => typing.attachments[0]!.sent.length);
      await pass();
      expect(typing.attachments[0]!.sent, `input after ${turns} turns`).toHaveLength(sent);

      const claiming = await appOsHarness();
      const checked = Promise.withResolvers<Allowed>();
      const peer = await claiming.connect();
      claiming.authorize.mockResolvedValueOnce(allowed).mockResolvedValueOnce(allowed).mockReturnValueOnce(checked.promise);
      peer.open("t");
      await until(() => expect(claiming.authorize).toHaveBeenCalledTimes(3));
      const joined = vi.spyOn(claiming.ownership, "attach");
      checked.resolve(allowed);
      const claims = await change(claiming, () => joined.mock.calls.length);
      await pass();
      expect(joined, `lease after ${turns} turns`).toHaveBeenCalledTimes(claims);
      await cleanupHarness();
    }
  });
});

it("keeps the slot of a closed stream until its terminal setup has settled", async () => {
  const admitted = Promise.withResolvers<void>();
  const withWorkspace = vi.fn(async (_owner: string, _workspace: string, _action: string, run: () => Promise<unknown>) => {
    await admitted.promise;
    return run();
  });
  const h = await appOsHarness({}, { withWorkspace });
  const peer = await h.connect();
  for (let index = 0; index < APP_OS_STREAMS_PER_DOCUMENT; index++) peer.open(`s${index}`);
  try {
    await until(() => expect(withWorkspace).toHaveBeenCalledTimes(APP_OS_STREAMS_PER_DOCUMENT));
    for (let index = 0; index < APP_OS_STREAMS_PER_DOCUMENT; index++) peer.send({ type: "close", id: `s${index}` });
    await pass();
    peer.open("more");
    expect(peer.refusedWith("more")).toEqual(["busy"]);
  } finally {
    admitted.resolve();
  }
  await Promise.all(withWorkspace.mock.results.map(({ value }) => value));
  await pass();
  peer.open("after");
  expect(peer.refusedWith("after")).toEqual([]);
  await until(() => expect(peer.has("opened", "after")).toBe(true));
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HcCallError, type HcConnection } from "@desktop/main/local-terminals/hc-client";
import { createHerdrLayouts } from "@desktop/main/local-terminals/herdr-layouts";
import { HerdrLayoutSchema, type HerdrLayout } from "@desktop/shared/herdr-layouts";
import type { LocalMachine } from "@desktop/shared/local-terminals";

// Spec 2720, Reading: one validated layout per ssh machine, read when something
// says it changed, with a 60 s check behind that.

const id = (prefix: "sp" | "t" | "p", n: number) => `${prefix}${n.toString(16).padStart(32, "0")}`;
/** A document with one space, named so each read can be told apart. */
const doc = (name = "work") => ({
  spaces: [{
    id: id("sp", 1), name,
    tabs: [{ id: id("t", 1), name: "", root: { type: "row", id: id("t", 1), children: [{ type: "block", id: id("p", 1), content: { terminal: "t1" } }] } }],
  }],
});
const answer = (version: number, name?: string) => ({ value: doc(name), version });
const machine = (name: string, extra: Partial<LocalMachine> = {}): LocalMachine => ({
  name, target: `${name}.example`, state: "connected", temporary: false, ...extra,
});
const CORE_A = "aaaaaaaa";
const CORE_B = "bbbbbbbb";
const brief = (layout: HerdrLayout) => ({ machine: layout.machine, state: layout.state, version: layout.version, space: layout.spaces[0]?.name ?? null });
const flush = () => vi.advanceTimersByTimeAsync(0);

type Answer = () => Promise<unknown>;

function setup(machines: LocalMachine[]) {
  const world = {
    machines,
    /** What `doc.get` answers for each machine; replaced as a test goes on. */
    docs: {} as Record<string, Answer>,
    ensure: async (): Promise<void> => {},
    list: async (): Promise<LocalMachine[]> => world.machines,
  };
  const call = vi.fn((_method: string, params: Record<string, unknown>, _timeoutMs?: number): Promise<unknown> =>
    (world.docs[String(params.on)] ?? (async () => answer(1)))());
  const connection: HcConnection = {
    version: "0.1.23", call, attach: () => Promise.reject(new Error("not used")), onDisconnect: () => {}, close: () => {},
  };
  const ensure = vi.fn(async () => { await world.ensure(); return connection; });
  const list = vi.fn(() => world.list());
  const onChange = vi.fn((layout: HerdrLayout) => { HerdrLayoutSchema.parse(layout); });
  const layouts = createHerdrLayouts({ ensure, machines: list, onChange });
  return {
    world, call, ensure, list, onChange, layouts,
    reads: (name = "vps") => call.mock.calls.filter(([, params]) => params.on === name).length,
    announced: () => onChange.mock.calls.map(([layout]) => brief(layout)),
  };
}
/** An answer a test gives when it chooses. */
function held() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<unknown>((resolveHeld, rejectHeld) => { resolve = resolveHeld; reject = rejectHeld; });
  return { get: () => promise, resolve, reject };
}
const unavailable: Answer = () => Promise.reject(new HcCallError("unavailable"));

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("starting", () => {
  it("reads the Herdr document of connected machines only, and announces nothing it returns", async () => {
    const t = setup([machine("vps"), machine("away", { state: "unreachable" })]);
    const started = await t.layouts.start();
    expect(t.call.mock.calls).toEqual([["doc.get", { name: "herdr-app", on: "vps" }, 5_000]]);
    expect(started.map(brief)).toEqual([
      { machine: "vps", state: "ready", version: 1, space: "work" },
      { machine: "away", state: "offline", version: 0, space: null },
    ]);
    expect(started[0]!.spaces[0]!.tabs[0]!.terminals).toEqual(["vps/t1"]);
    expect(t.onChange).not.toHaveBeenCalled();
  });

  it("resolves once every first read has settled, even when changes keep causing more", async () => {
    const t = setup([machine("vps"), machine("slow")]);
    const slow = held();
    t.world.docs.slow = slow.get;
    const done = vi.fn();
    const started = t.layouts.start().then((result) => { done(); return result; });
    await flush();
    expect(t.reads()).toBe(1);
    expect(done).not.toHaveBeenCalled();
    t.layouts.docChanged("slow");
    t.world.docs.slow = () => new Promise(() => {});
    slow.reject(new Error("local terminal call timed out"));
    await flush();
    expect(done).toHaveBeenCalledOnce();
    expect((await started).map(brief)).toEqual([
      { machine: "vps", state: "ready", version: 1, space: "work" },
      { machine: "slow", state: "offline", version: 0, space: null },
    ]);
  });

  it("answers with what is known after 1.5 s, and announces what is read later", async () => {
    const t = setup([machine("vps"), machine("slow")]);
    const slow = held();
    t.world.docs.slow = slow.get;
    const done = vi.fn();
    const started = t.layouts.start().then((result) => { done(); return result; });
    await vi.advanceTimersByTimeAsync(1_499);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect((await started).map(brief)).toEqual([{ machine: "vps", state: "ready", version: 1, space: "work" }]);
    expect(t.onChange).not.toHaveBeenCalled();
    slow.resolve(answer(3, "late"));
    await flush();
    expect(t.announced()).toEqual([{ machine: "slow", state: "ready", version: 3, space: "late" }]);
  });

  // Every moment around the 1.5 s answer: a layout is in it or announced, never lost.
  it("never loses a layout that is read just as it answers", async () => {
    for (let ticks = 0; ticks < 12; ticks += 1) {
      const t = setup([machine("slow")]);
      const slow = held();
      t.world.docs.slow = slow.get;
      const started = t.layouts.start();
      await flush();
      vi.advanceTimersByTime(1_500);
      for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
      slow.resolve(answer(1));
      const answered = (await started).length;
      await flush();
      expect(answered + t.onChange.mock.calls.length, `after ${ticks} ticks`).toBe(1);
      t.layouts.stop();
    }
  });

  it("answers while the machines are still being listed, and lists again at the next check when that fails", async () => {
    const t = setup([machine("vps")]);
    let fail!: (error: Error) => void;
    t.world.list = () => new Promise((_resolve, reject) => { fail = reject; });
    const started = t.layouts.start();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await started).toEqual([]);
    fail(new Error("core is down"));
    t.world.list = async () => t.world.machines;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.announced()).toEqual([{ machine: "vps", state: "ready", version: 1, space: "work" }]);
  });

  it("returns the current layouts without reading again while running, and starts fresh after a stop", async () => {
    const t = setup([machine("vps")]);
    const [first, second] = await Promise.all([t.layouts.start(), t.layouts.start()]);
    expect(second).toEqual(first);
    t.world.docs.vps = async () => answer(2, "later");
    t.layouts.docChanged("vps");
    await flush();
    expect((await t.layouts.start()).map(brief)).toEqual([{ machine: "vps", state: "ready", version: 2, space: "later" }]);
    expect(t.reads()).toBe(2);
    expect(t.list).toHaveBeenCalledOnce();

    t.layouts.stop();
    t.world.docs.vps = unavailable;
    expect((await t.layouts.start()).map(brief)).toEqual([{ machine: "vps", state: "offline", version: 0, space: null }]);
    expect(t.reads()).toBe(3);
  });

  it.each(["ensure", "list"] as const)("rejects and stays stopped when %s fails", async (step) => {
    const t = setup([machine("vps")]);
    const works = t.world[step];
    t.world[step] = () => Promise.reject(new Error("core is down"));
    await expect(t.layouts.start()).rejects.toThrow("core is down");
    const calls = t.ensure.mock.calls.length;
    t.layouts.machinesChanged();
    t.layouts.docChanged("vps");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(t.ensure).toHaveBeenCalledTimes(calls);
    Object.assign(t.world, { [step]: works });
    expect((await t.layouts.start()).map((layout) => layout.state)).toEqual(["ready"]);
  });
});

describe("changes", () => {
  it("reads once more for ten changes during one read", async () => {
    const t = setup([machine("vps")]);
    await t.layouts.start();
    const read = held();
    t.world.docs.vps = read.get;
    t.layouts.docChanged("vps");
    await flush();
    expect(t.reads()).toBe(2);
    for (let n = 0; n < 10; n += 1) t.layouts.docChanged("vps");
    await flush();
    expect(t.reads()).toBe(2);
    t.world.docs.vps = async () => answer(3, "last");
    read.resolve(answer(2, "middle"));
    await flush();
    expect(t.reads()).toBe(3);
    expect(t.announced().map((layout) => layout.space)).toEqual(["middle", "last"]);
  });

  it("announces a version once, and one that went down as a change", async () => {
    const t = setup([machine("vps")]);
    await t.layouts.start();
    t.world.docs.vps = async () => answer(5);
    t.layouts.docChanged("vps");
    await flush();
    t.layouts.docChanged("vps");
    await flush();
    expect(t.reads()).toBe(3);
    expect(t.announced().map((layout) => layout.version)).toEqual([5]);
    t.world.docs.vps = async () => answer(2, "restored");
    t.layouts.docChanged("vps");
    await flush();
    expect(t.announced().slice(1)).toEqual([{ machine: "vps", state: "ready", version: 2, space: "restored" }]);
  });

  it("says when a document is missing or of an unknown format", async () => {
    const t = setup([machine("vps")]);
    await t.layouts.start();
    t.world.docs.vps = async () => ({ value: null, version: 0 });
    t.layouts.docChanged("vps");
    await flush();
    t.world.docs.vps = async () => ({ value: { spaces: "?" }, version: 7 });
    t.layouts.docChanged("vps");
    await flush();
    expect(t.announced()).toEqual([
      { machine: "vps", state: "none", version: 0, space: null },
      { machine: "vps", state: "unsupported", version: 7, space: null },
    ]);
  });

  it("carries on when a listener throws", async () => {
    const t = setup([machine("vps")]);
    await t.layouts.start();
    t.onChange.mockImplementationOnce(() => { throw new Error("window is gone"); });
    for (const version of [2, 3]) {
      t.world.docs.vps = async () => answer(version);
      t.layouts.docChanged("vps");
      await flush();
    }
    expect(t.announced().map((layout) => layout.version)).toEqual([2, 3]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("ignores a change on an unknown machine", async () => {
    const t = setup([machine("vps")]);
    await t.layouts.start();
    t.layouts.docChanged("other");
    await flush();
    expect(t.call).toHaveBeenCalledOnce();
    expect(t.list).toHaveBeenCalledOnce();
  });
});

describe("a fresh look after missed events", () => {
  it("reads every connected machine once more, also behind a read in flight, and lists once", async () => {
    const t = setup([machine("vps"), machine("slow"), machine("away", { state: "unreachable" })]);
    await t.layouts.start();
    const read = held();
    t.world.docs.slow = read.get;
    t.layouts.docChanged("slow");
    await flush();
    t.world.docs.vps = async () => answer(2);
    t.world.docs.slow = async () => answer(3);
    t.world.machines = [machine("vps"), machine("slow"), machine("away"), machine("new")];
    t.layouts.refresh();
    await flush();
    read.resolve(answer(2));
    await flush();
    expect([t.reads(), t.reads("slow"), t.reads("away"), t.reads("new")]).toEqual([2, 3, 1, 1]);
    expect(t.list).toHaveBeenCalledTimes(2);
    expect(t.announced().filter((layout) => layout.machine === "slow").at(-1)?.version).toBe(3);
  });

  it("does nothing while stopped", async () => {
    const t = setup([machine("vps")]);
    t.layouts.refresh();
    await flush();
    expect(t.ensure).not.toHaveBeenCalled();
  });
});

describe("the 60 s check", () => {
  it("re-reads, and finds a machine that connected without any other signal", async () => {
    const t = setup([machine("vps"), machine("away", { state: "connecting" })]);
    await t.layouts.start();
    t.world.machines = [machine("vps"), machine("away")];
    t.world.docs.vps = async () => answer(2);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(t.call).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect([t.reads(), t.reads("away")]).toEqual([2, 1]);
    expect(t.announced().map((layout) => [layout.machine, layout.state, layout.version])).toEqual([["vps", "ready", 2], ["away", "ready", 1]]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect([t.reads(), t.reads("away")]).toEqual([3, 2]);
    expect(t.onChange).toHaveBeenCalledTimes(2);
  });

  it("does not add a read to one in flight", async () => {
    const t = setup([machine("vps")]);
    await t.layouts.start();
    const read = held();
    await vi.advanceTimersByTimeAsync(59_999);
    t.world.docs.vps = read.get;
    t.layouts.docChanged("vps");
    await vi.advanceTimersByTimeAsync(1);
    read.resolve(answer(2));
    await flush();
    expect(t.reads()).toBe(2);
  });

  it.each(["ensure", "list"] as const)("logs a failing %s and keeps the layouts", async (step) => {
    const t = setup([machine("vps")]);
    await t.layouts.start();
    const works = t.world[step];
    t.world[step] = () => Promise.reject(new Error("core is down"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), "Error: core is down");
    expect(t.onChange).not.toHaveBeenCalled();
    expect((await t.layouts.start()).map((layout) => layout.state)).toEqual(["ready"]);
    Object.assign(t.world, { [step]: works });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.reads()).toBe(2);
  });
});

describe("stopping", () => {
  it("calls nothing afterwards and ignores late results", async () => {
    const t = setup([machine("vps"), machine("bad")]);
    t.world.docs.bad = unavailable;
    await t.layouts.start();
    const read = held();
    t.world.docs.vps = read.get;
    t.layouts.docChanged("vps");
    t.layouts.docChanged("vps");
    await flush();
    t.layouts.stop();
    const calls = [t.call, t.ensure, t.list].map((mock) => mock.mock.calls.length);
    read.resolve(answer(2));
    t.layouts.docChanged("vps");
    t.layouts.machinesChanged();
    await vi.advanceTimersByTimeAsync(180_000);
    expect([t.call, t.ensure, t.list].map((mock) => mock.mock.calls.length)).toEqual(calls);
    expect(t.onChange).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores a listing that arrives after it, also once started again", async () => {
    const t = setup([machine("vps")]);
    let finish!: (machines: LocalMachine[]) => void;
    t.world.list = () => new Promise((resolve) => { finish = resolve; });
    const first = t.layouts.start();
    await flush();
    t.layouts.stop();
    t.world.list = async () => t.world.machines;
    await t.layouts.start();
    finish([machine("old")]);
    expect(await first).toEqual([]);
    expect(t.reads("old")).toBe(0);
    expect((await t.layouts.start()).map((layout) => layout.machine)).toEqual(["vps"]);
    t.layouts.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("stopping from a listener", () => {
  it.each([
    ["went offline", { state: "unreachable" as const }], ["is another machine now", { coreId: CORE_B }],
  ])("leaves nothing behind when the first machine %s, and the next start reads every machine", async (_name, change) => {
    const before = [machine("vps", { coreId: CORE_A }), machine("other")];
    const t = setup(before);
    await t.layouts.start();
    t.onChange.mockImplementationOnce(() => t.layouts.stop());
    t.world.machines = [machine("vps", { coreId: CORE_A, ...change }), machine("other")];
    t.layouts.machinesChanged();
    await flush();
    expect(t.onChange).toHaveBeenCalledOnce();
    expect([t.reads(), t.reads("other")]).toEqual([1, 1]);
    expect(vi.getTimerCount()).toBe(0);
    t.world.machines = before;
    expect((await t.layouts.start()).map((layout) => layout.state)).toEqual(["ready", "ready"]);
    expect([t.reads(), t.reads("other")]).toEqual([2, 2]);
  });
});

describe("reads in flight", () => {
  const names = Array.from({ length: 12 }, (_, n) => `m${n}`);
  /** Twelve machines that answer when told. */
  function busy() {
    const t = setup(names.map((name) => machine(name)));
    const answers = names.map(() => held());
    names.forEach((name, n) => { t.world.docs[name] = answers[n]!.get; });
    return { ...t, answers, asked: () => t.call.mock.calls.map(([, params]) => params.on) };
  }

  it("are at most 8 across all machines; the others follow in turn, also after a failure", async () => {
    const t = busy();
    const started = t.layouts.start();
    await flush();
    expect(t.asked()).toEqual(names.slice(0, 8));
    t.answers[3]!.resolve(answer(1));
    await flush();
    expect(t.asked()).toEqual(names.slice(0, 9));
    t.answers[0]!.reject(new HcCallError("unavailable"));
    await flush();
    expect(t.asked()).toEqual(names.slice(0, 10));
    for (const each of t.answers) each.resolve(answer(1));
    expect((await started).map((layout) => layout.state)).toEqual(["offline", ...Array(11).fill("ready")]);
    expect(t.call).toHaveBeenCalledTimes(12);
  });

  it("skip a waiting machine that was removed or is no longer connected", async () => {
    const t = busy();
    const started = t.layouts.start();
    await flush();
    t.world.machines = names.filter((name) => name !== "m8").map((name) => machine(name, name === "m9" ? { state: "unreachable" } : {}));
    t.layouts.machinesChanged();
    await flush();
    for (const each of t.answers) each.resolve(answer(1));
    await started;
    expect(t.asked()).toEqual([...names.slice(0, 8), "m10", "m11"]);
  });

  it("still count after a stop, whose waiting reads never start", async () => {
    const t = busy();
    const first = t.layouts.start();
    await flush();
    t.layouts.stop();
    const second = t.layouts.start();
    await flush();
    expect(t.call).toHaveBeenCalledTimes(8);
    for (const each of t.answers) each.resolve(answer(1));
    expect(await first).toEqual([]);
    expect(await second).toHaveLength(12);
    expect(t.call).toHaveBeenCalledTimes(20);
  });
});

describe("failing reads", () => {
  it("keeps the last spaces as offline and retries after 5 s, doubling to 60 s", async () => {
    const t = setup([machine("vps")]);
    await t.layouts.start();
    t.world.docs.vps = unavailable;
    t.layouts.docChanged("vps");
    await flush();
    expect(t.announced()).toEqual([{ machine: "vps", state: "offline", version: 1, space: "work" }]);
    let reads = t.reads();
    // The 60 s checks that fall inside these waits never read it sooner.
    for (const seconds of [5, 10, 20, 40, 60, 60]) {
      await vi.advanceTimersByTimeAsync(seconds * 1_000 - 1);
      expect(t.reads()).toBe(reads);
      await vi.advanceTimersByTimeAsync(1);
      reads += 1;
      expect(t.reads()).toBe(reads);
    }
    expect(t.onChange).toHaveBeenCalledOnce();

    // A change reads it at once; the same version still announces that it is back.
    t.world.docs.vps = async () => answer(1);
    t.layouts.docChanged("vps");
    await flush();
    expect(t.announced()[1]).toEqual({ machine: "vps", state: "ready", version: 1, space: "work" });
    // Success resets the wait.
    t.world.docs.vps = unavailable;
    t.layouts.docChanged("vps");
    await flush();
    reads = t.reads();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.reads()).toBe(reads + 1);
  });

  it.each([
    ["no envelope", null], ["no value", { version: 1 }], ["a negative version", { value: null, version: -1 }],
    ["an unsafe version", { value: null, version: 2 ** 60 }],
  ])("treats a malformed answer (%s) as offline and logs nothing from it", async (_name, reply) => {
    const t = setup([machine("vps")]);
    await t.layouts.start();
    t.world.docs.vps = async () => reply;
    t.layouts.docChanged("vps");
    await flush();
    expect(t.announced()).toEqual([{ machine: "vps", state: "offline", version: 1, space: "work" }]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), "HcProtocolError: local terminal runtime protocol error");
  });

  it("gives none for a core that needs an update, and reads it again at the 60 s check", async () => {
    const t = setup([machine("vps")]);
    t.world.docs.vps = () => Promise.reject(new HcCallError("needs_update"));
    expect((await t.layouts.start()).map(brief)).toEqual([{ machine: "vps", state: "none", version: 0, space: null }]);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(t.reads()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.reads()).toBe(2);
    expect(t.onChange).not.toHaveBeenCalled();
  });
});

describe("machines", () => {
  it("reads new and reconnected ones, and leaves the others alone", async () => {
    const t = setup([machine("vps"), machine("away")]);
    await t.layouts.start();
    t.world.machines = [machine("vps"), machine("away", { state: "unreachable" }), machine("new")];
    t.layouts.machinesChanged();
    await flush();
    expect([t.reads(), t.reads("away"), t.reads("new")]).toEqual([1, 1, 1]);
    expect(t.announced()).toEqual([
      { machine: "away", state: "offline", version: 1, space: "work" },
      { machine: "new", state: "ready", version: 1, space: "work" },
    ]);
    t.world.machines = [machine("vps"), machine("away"), machine("new")];
    t.layouts.machinesChanged();
    await flush();
    expect([t.reads(), t.reads("away"), t.reads("new")]).toEqual([1, 2, 1]);
    expect(t.announced()[2]).toEqual({ machine: "away", state: "ready", version: 1, space: "work" });
  });

  it("does not retry or revive a machine while it is listed as not connected", async () => {
    const t = setup([machine("vps"), machine("bad")]);
    t.world.docs.bad = unavailable;
    await t.layouts.start();
    const read = held();
    t.world.docs.vps = read.get;
    // The second change asks for one more read after this one.
    t.layouts.docChanged("vps");
    t.layouts.docChanged("vps");
    await flush();
    t.world.machines = [machine("vps", { state: "unreachable" }), machine("bad", { state: "unreachable" })];
    t.layouts.machinesChanged();
    await flush();
    read.resolve(answer(2));
    await vi.advanceTimersByTimeAsync(120_000);
    expect([t.reads(), t.reads("bad")]).toEqual([2, 1]);
    expect(t.announced()).toEqual([{ machine: "vps", state: "offline", version: 1, space: "work" }]);
  });

  it("looks again when a machine listed as not connected reports a change", async () => {
    const t = setup([machine("vps", { state: "connecting" })]);
    await t.layouts.start();
    t.world.machines = [machine("vps")];
    t.layouts.docChanged("vps");
    await flush();
    expect(t.announced()).toEqual([{ machine: "vps", state: "ready", version: 1, space: "work" }]);
  });

  it("lists once more for changes during one listing", async () => {
    const t = setup([machine("vps")]);
    await t.layouts.start();
    let finish!: (machines: LocalMachine[]) => void;
    t.world.list = () => new Promise((resolve) => { finish = resolve; });
    t.layouts.machinesChanged();
    await flush();
    for (let n = 0; n < 5; n += 1) t.layouts.machinesChanged();
    t.world.list = async () => [machine("vps"), machine("new")];
    finish([machine("vps")]);
    await flush();
    expect(t.list).toHaveBeenCalledTimes(3);
    expect(t.reads("new")).toBe(1);
  });

  // Every moment around the end of a listing: none may lose the change.
  it.each(["succeeds", "fails"])("lists again for a change that arrives while or just as a listing %s", async (outcome) => {
    for (let ticks = 0; ticks < 12; ticks += 1) {
      const t = setup([machine("vps")]);
      await t.layouts.start();
      let settle!: () => void;
      t.world.list = () => new Promise((resolve, reject) => {
        settle = () => (outcome === "fails" ? reject(new Error("core is down")) : resolve([machine("vps")]));
      });
      t.layouts.machinesChanged();
      await flush();
      settle();
      for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
      t.world.list = async () => [machine("vps"), machine("new")];
      t.layouts.machinesChanged();
      await flush();
      expect(t.reads("new"), `after ${ticks} ticks`).toBe(1);
      t.layouts.stop();
    }
  });

  it("drops a removed machine with its retry and its read in flight, and announces nothing", async () => {
    const t = setup([machine("vps"), machine("bad")]);
    t.world.docs.bad = unavailable;
    await t.layouts.start();
    const read = held();
    t.world.docs.vps = read.get;
    t.layouts.docChanged("vps");
    await flush();
    t.world.machines = [];
    t.layouts.machinesChanged();
    await flush();
    read.resolve(answer(2));
    t.layouts.docChanged("vps");
    await vi.advanceTimersByTimeAsync(120_000);
    expect([t.reads(), t.reads("bad")]).toEqual([2, 1]);
    expect(t.onChange).not.toHaveBeenCalled();
    expect(await t.layouts.start()).toEqual([]);
  });

  it("ignores a read that finishes after the name was re-added with another core", async () => {
    const t = setup([machine("vps", { coreId: CORE_A })]);
    await t.layouts.start();
    const oldRead = held();
    const newRead = held();
    t.world.docs.vps = oldRead.get;
    t.layouts.docChanged("vps");
    await flush();
    t.world.machines = [machine("vps", { coreId: CORE_B })];
    t.world.docs.vps = newRead.get;
    t.layouts.machinesChanged();
    // Even before the new listing has been read.
    oldRead.resolve(answer(2, "old"));
    await flush();
    // The old machine's layout is gone before the new one is read.
    expect(t.announced()).toEqual([{ machine: "vps", state: "offline", version: 0, space: null }]);
    newRead.resolve(answer(1, "new"));
    await flush();
    expect(t.announced().slice(1)).toEqual([{ machine: "vps", state: "ready", version: 1, space: "new" }]);
  });

  it.each([
    ["the same core at another target", { coreId: CORE_A }, { coreId: CORE_A, target: "moved" }, true],
    ["a core id learned later", {}, { coreId: CORE_A }, true],
    ["another target without a core id", {}, { target: "moved" }, false],
    ["another core at the same target", { coreId: CORE_A }, { coreId: CORE_B }, false],
  ] as Array<[string, Partial<LocalMachine>, Partial<LocalMachine>, boolean]>)("tells machines apart: %s", async (_name, before, after, same) => {
    const t = setup([machine("vps", before)]);
    await t.layouts.start();
    t.world.machines = [machine("vps", after)];
    t.layouts.machinesChanged();
    await flush();
    expect(t.reads()).toBe(same ? 1 : 2);
  });

  it("remembers a core id that a listing leaves out", async () => {
    const t = setup([machine("vps", { coreId: CORE_A })]);
    await t.layouts.start();
    for (const listed of [machine("vps", { state: "unreachable" }), machine("vps", { state: "unreachable", coreId: CORE_B })]) {
      t.world.machines = [listed];
      t.layouts.machinesChanged();
      await flush();
    }
    expect(t.announced()).toEqual([
      { machine: "vps", state: "offline", version: 1, space: "work" },
      { machine: "vps", state: "offline", version: 0, space: null },
    ]);
  });

  it("keeps at most 64 machines", async () => {
    const t = setup(Array.from({ length: 70 }, (_, n) => machine(`m${n}`)));
    expect(await t.layouts.start()).toHaveLength(64);
    expect(t.call).toHaveBeenCalledTimes(64);
  });
});

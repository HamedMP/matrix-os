import { describe, expect, it, vi } from "vitest";
import { createSharedBrowserBroker, type SharedBrowserDriverResult } from "../../../packages/gateway/src/shared-browser/broker.js";
import { createBrowserScreen } from "../../../packages/gateway/src/live-control/browser-screen.js";
import { createGeminiLiveModel } from "../../../packages/gateway/src/live-control/gemini-live-model.js";
import { buildSetupMessage } from "../../../packages/gateway/src/onboarding/gemini-live.js";
import { describeScreen } from "../../../packages/gateway/src/live-control/prompt.js";
import { createLiveControlRuntime } from "../../../packages/gateway/src/live-control/runtime.js";
import { LiveScreenError } from "../../../packages/gateway/src/live-control/screen.js";

// Outcome: Live Control drives the Matrix Browser only through the real broker,
// so it obeys the same single-writer and fresh-observation rules as every agent.
function setup() {
  let snapshots = 0;
  const driver = {
    execute: vi.fn(async (input: { action: string }): Promise<SharedBrowserDriverResult> => (input.action === "snapshot"
      ? { success: true, observationId: `obs-${++snapshots}`, title: "Tasks", url: "https://tasks.example/", content: "Tasks",
        elements: [{ ref: "r1", role: "textbox", name: "New task" }, { ref: "r2", role: "button", name: "Add" }] }
      : { success: true })),
    invalidateObservation: vi.fn(), detach: vi.fn(async () => {}),
  };
  const broker = createSharedBrowserBroker({ ownerId: "owner", driver, setHumanControl: async () => {}, runTtlMs: 60_000, drainTimeoutMs: 100 });
  const sentToChrome = () => driver.execute.mock.calls.map((call) => call[0] as Record<string, unknown>);
  return { broker, driver, sentToChrome, signal: new AbortController().signal };
}

describe("the Matrix Browser as a Live Control screen", () => {
  it("reads the page as numbered elements and clicks the one it is given by its browser ref", async () => {
    const s = setup();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const reading = await screen.observe(s.signal);
      expect(reading).toMatchObject({ id: "obs-1", title: "Tasks", url: "https://tasks.example/", text: "Tasks",
        elements: [{ index: 0, role: "textbox", name: "New task" }, { index: 1, role: "button", name: "Add" }] });
      await screen.execute({ kind: "click", element: 1 }, { readingId: reading.id, element: reading.elements[1] }, s.signal);
      expect(s.sentToChrome().at(-1)).toEqual({ action: "click", observationId: "obs-1", ref: "r2" });
      expect(s.broker.status().run).toMatchObject({ harness: "live_control", runId: "lc1" });
    } finally { await screen.close(); await s.broker.close(); }
  });

  it("refuses a second command on a reading that was already used, before it reaches Chrome", async () => {
    const s = setup();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const reading = await screen.observe(s.signal);
      await screen.execute({ kind: "scroll", direction: "down", steps: 2 }, { readingId: reading.id }, s.signal);
      await expect(screen.execute({ kind: "click", element: 1 }, { readingId: reading.id, element: reading.elements[1] }, s.signal))
        .rejects.toMatchObject({ code: "screen_changed" });
      expect(s.sentToChrome().map((action) => action.action)).toEqual(["snapshot", "scroll"]);
    } finally { await screen.close(); await s.broker.close(); }
  });

  it.each([
    [{ kind: "type", element: 0, text: "Buy milk" } as const, 0, { action: "type", ref: "r1", text: "Buy milk" }],
    [{ kind: "type", text: "hello" } as const, undefined, { action: "insert_text", text: "hello" }],
    [{ kind: "press", keys: ["meta", "shift", "a"] } as const, undefined, { action: "press", key: "a", modifiers: ["meta", "shift"] }],
    [{ kind: "press", keys: ["enter"] } as const, undefined, { action: "press", key: "enter" }],
    [{ kind: "open", target: "https://example.com/flights" } as const, undefined, { action: "navigate", url: "https://example.com/flights" }],
  ])("sends %j to the browser as the matching action", async (command, index, expected) => {
    const s = setup();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const reading = await screen.observe(s.signal);
      await screen.execute(command, { readingId: reading.id, ...(index === undefined ? {} : { element: reading.elements[index] }) }, s.signal);
      expect(s.sentToChrome().at(-1)).toMatchObject(expected);
    } finally { await screen.close(); await s.broker.close(); }
  });

  it("says a key the browser cannot press is unsupported, and sends nothing", async () => {
    const s = setup();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const reading = await screen.observe(s.signal);
      await expect(screen.execute({ kind: "press", keys: ["f5"] }, { readingId: reading.id }, s.signal)).rejects.toMatchObject({ code: "unsupported" });
      expect(s.sentToChrome().map((action) => action.action)).toEqual(["snapshot"]);
    } finally { await screen.close(); await s.broker.close(); }
  });

  it("reports busy while a Chat agent holds the browser, and releases the browser when it closes", async () => {
    const s = setup();
    const chat = { ownerId: "owner", chatId: "chat-1", runId: "run-chat", harness: "pi" as const };
    const chatRun = new AbortController();
    s.broker.openRun(chat, chatRun.signal);
    await s.broker.execute(chat, { action: "snapshot" }, chatRun.signal);
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      await expect(screen.observe(s.signal)).rejects.toBeInstanceOf(LiveScreenError);
      await expect(screen.observe(s.signal)).rejects.toMatchObject({ code: "busy" });
      await s.broker.closeRun("run-chat");
      await expect(screen.observe(s.signal)).resolves.toMatchObject({ elements: [{ index: 0 }, { index: 1 }] });
      await screen.close();
      expect(s.broker.status()).toMatchObject({ phase: "idle", run: null });
    } finally { await s.broker.close(); }
  });

  it("shows as paused while the owner has taken the browser back", async () => {
    const s = setup();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      await screen.observe(s.signal);
      expect(screen.phase()).toBe("ready");
      await s.broker.control("owner", { action: "takeover" });
      expect(screen.phase()).toBe("paused");
    } finally { await screen.close(); await s.broker.close(); }
  });
});

// Outcome: one page that will not load never costs the owner the session, and
// the model can open, switch and close the Browser's own tabs.
describe("a page that fails to load", () => {
  async function failing() {
    const s = setup();
    const { SharedBrowserError } = await import("../../../packages/gateway/src/shared-browser/broker.js");
    let onErrorPage = false;
    s.driver.execute.mockImplementation(async (input: { action: string; url?: string }) => {
      if (input.action === "navigate" && input.url === "https://down.example/") { onErrorPage = true; throw new SharedBrowserError("browser_unavailable"); }
      if (input.action === "navigate") { onErrorPage = false; return { success: true }; }
      // Chrome's own error page has no address the Browser may read.
      if (input.action === "snapshot" && onErrorPage) throw new SharedBrowserError("invalid_action");
      return input.action === "snapshot" ? { success: true, observationId: `obs-${s.driver.execute.mock.calls.length}`, title: "Home", url: "https://ok.example/", elements: [{ ref: "r1", role: "link", name: "More" }] } : { success: true };
    });
    return s;
  }

  it("is reported as that page not loading, and the next address opens in the same session", async () => {
    const s = await failing();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const first = await screen.observe(s.signal);
      await expect(screen.execute({ kind: "open", target: "https://down.example/" }, { readingId: first.id }, s.signal)).rejects.toMatchObject({ code: "load_failed" });
      // The Browser is claimed again instead of waiting for the owner to press Stop.
      expect(s.broker.status().phase).not.toBe("unavailable");
      const errorPage = await screen.observe(s.signal);
      expect(errorPage.elements).toEqual([]);
      expect(describeScreen(errorPage)).toContain("cannot be read");
      await screen.execute({ kind: "open", target: "https://ok.example/" }, { readingId: errorPage.id }, s.signal);
      await expect(screen.observe(s.signal)).resolves.toMatchObject({ title: "Home", elements: [{ index: 0, name: "More" }] });
    } finally { await screen.close(); await s.broker.close(); }
  });

  it("acts on nothing but an address while the page cannot be read", async () => {
    const s = await failing();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const first = await screen.observe(s.signal);
      await expect(screen.execute({ kind: "open", target: "https://down.example/" }, { readingId: first.id }, s.signal)).rejects.toMatchObject({ code: "load_failed" });
      const errorPage = await screen.observe(s.signal);
      const before = s.sentToChrome().length;
      await expect(screen.execute({ kind: "press", keys: ["enter"] }, { readingId: errorPage.id }, s.signal)).rejects.toMatchObject({ code: "unsupported" });
      expect(s.sentToChrome()).toHaveLength(before);
    } finally { await screen.close(); await s.broker.close(); }
  });

  it("says an address the Browser will not open is a bad address", async () => {
    const s = setup();
    const { SharedBrowserError } = await import("../../../packages/gateway/src/shared-browser/broker.js");
    s.driver.execute.mockImplementation(async (input: { action: string }) => {
      if (input.action === "navigate") throw new SharedBrowserError("invalid_action");
      return { success: true, observationId: "obs-1", elements: [] };
    });
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const reading = await screen.observe(s.signal);
      await expect(screen.execute({ kind: "open", target: "https://nowhere.invalid/" }, { readingId: reading.id }, s.signal)).rejects.toMatchObject({ code: "bad_address" });
    } finally { await screen.close(); await s.broker.close(); }
  });
});

// Outcome: when the Browser gives a page to the owner (a sign-in, a human
// check, a page it will not automate), the session says so at once and the
// owner can still ask for another address. Fault: the session waits in silence
// until it times out, then never reaches the Browser again.
describe("a page the Browser hands to the owner", () => {
  const HANDOFF = "The owner must take over Chrome and review this page before automation continues.";
  function handing() {
    const s = setup();
    let guarded = true;
    s.driver.execute.mockImplementation(async (input: { action: string }): Promise<SharedBrowserDriverResult> => {
      if (input.action === "tab_new" || input.action === "navigate") { guarded = input.action === "navigate"; return { success: true, targetId: guarded ? "t-guarded" : "t-new" }; }
      if (input.action === "snapshot" && guarded) return { success: false, handoffRequested: true, relatedTargetHandoff: true, targetId: "t-guarded", elements: [], content: HANDOFF };
      return input.action === "snapshot" ? { success: true, observationId: `obs-${s.driver.execute.mock.calls.length}`, targetId: "t-new", title: "Home", url: "https://ok.example/", elements: [] } : { success: true };
    });
    return s;
  }
  const soon = <T>(work: Promise<T>) => Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("still waiting for the owner")), 2000))]);

  it("is reported at once as the owner's page, and nothing but leaving it is allowed", async () => {
    const s = handing();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const reading = await soon(screen.observe(s.signal, { frame: true }));
      expect(reading).toMatchObject({ elements: [], unreadable: true, owner: true });
      expect(describeScreen(reading)).toContain("handed to the owner");
      expect(screen.phase()).toBe("paused");
      await expect(screen.execute({ kind: "type", text: "hello" }, { readingId: reading.id }, s.signal)).rejects.toMatchObject({ code: "owner_page" });
      expect(s.sentToChrome().map((action) => action.action)).toEqual(["tabs", "snapshot"]);
    } finally { await screen.close(); await s.broker.close(); }
  });

  it("opens the next address in a new tab under a new run, without touching that page again", async () => {
    const s = handing();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const reading = await soon(screen.observe(s.signal));
      await soon(screen.execute({ kind: "open", target: "https://ok.example/" }, { readingId: reading.id }, s.signal));
      expect(s.sentToChrome().at(-1)).toEqual({ action: "tab_new", url: "https://ok.example/" });
      expect(s.broker.status()).toMatchObject({ phase: "agent", run: { runId: "lc1r1" } });
      await expect(soon(screen.observe(s.signal))).resolves.toMatchObject({ title: "Home" });
    } finally { await screen.close(); await s.broker.close(); }
  });

  it("carries on when the Browser ends the run over the same page a second time", async () => {
    const s = handing();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      await soon(screen.observe(s.signal));
      await s.broker.control("owner", { action: "resume" });
      const again = await soon(screen.observe(s.signal));
      expect(again).toMatchObject({ unreadable: true, owner: true });
      await soon(screen.execute({ kind: "open", target: "https://ok.example/" }, { readingId: again.id }, s.signal));
      await expect(soon(screen.observe(s.signal))).resolves.toMatchObject({ title: "Home" });
    } finally { await screen.close(); await s.broker.close(); }
  });

  it("does not take the Browser back from an owner who took it themselves", async () => {
    const s = setup();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      await screen.observe(s.signal);
      await s.broker.control("owner", { action: "takeover" });
      const reading = await soon(screen.observe(s.signal));
      expect(describeScreen(reading)).toContain("owner has taken the Browser");
      await expect(screen.execute({ kind: "open", target: "https://ok.example/" }, { readingId: reading.id }, s.signal)).rejects.toMatchObject({ code: "owner_page" });
      expect(s.broker.status().phase).toBe("human");
      await s.broker.control("owner", { action: "resume" });
      await expect(soon(screen.observe(s.signal))).resolves.toMatchObject({ title: "Tasks" });
    } finally { await screen.close(); await s.broker.close(); }
  });
});

describe("the Browser's tabs", () => {
  function tabbed() {
    const s = setup();
    let tabs = [{ targetId: "t-a", title: "", url: "https://a.example/" }, { targetId: "t-b", title: "", url: "https://b.example/" }, { targetId: "t-c", title: "", url: "" }];
    let current = "t-b";
    s.driver.execute.mockImplementation(async (input: { action: string; targetId?: string }) => {
      if (input.action === "tabs") return { success: true, tabs };
      if (input.action === "tab_close") { tabs = tabs.filter((tab) => tab.targetId !== input.targetId); return { success: true }; }
      if (input.action === "tab_switch") { current = input.targetId!; return { success: true }; }
      if (input.action === "snapshot") return { success: true, observationId: `obs-${s.driver.execute.mock.calls.length}`, targetId: current, title: "B", url: "https://b.example/", elements: [] };
      return { success: true };
    });
    return s;
  }

  it("show the page just read for the tab in view, even when the list was taken while it was still loading", async () => {
    const s = setup();
    s.driver.execute.mockImplementation(async (input: { action: string }) => (input.action === "tabs"
      ? { success: true, tabs: [{ targetId: "t-a", title: "", url: "" }] }
      : { success: true, observationId: "obs-1", targetId: "t-a", title: "A", url: "https://a.example/", elements: [] }));
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const reading = await screen.observe(s.signal, { frame: true });
      expect(describeScreen(reading)).toContain("Tabs:\n1 https://a.example/ (this one)");
    } finally { await screen.close(); await s.broker.close(); }
  });

  it("are listed for the model with numbers that keep meaning the same tab", async () => {
    const s = tabbed();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const reading = await screen.observe(s.signal, { frame: true });
      expect(reading.tabs).toEqual([{ number: 1, url: "https://a.example/", current: false }, { number: 2, url: "https://b.example/", current: true }, { number: 3, url: "", current: false }]);
      expect(describeScreen(reading)).toContain("Tabs:\n1 https://a.example/\n2 https://b.example/ (this one)\n3 a page that did not load");
      await screen.execute({ kind: "tab_close", tab: 1 }, { readingId: reading.id }, s.signal);
      expect(s.sentToChrome().at(-1)).toEqual({ action: "tab_close", targetId: "t-a" });
      // Tab 2 is still tab 2 after tab 1 went away.
      const after = await screen.observe(s.signal, { frame: true });
      expect(after.tabs?.map((tab) => tab.number)).toEqual([2, 3]);
      await screen.execute({ kind: "tab_switch", tab: 3 }, { readingId: after.id }, s.signal);
      expect(s.sentToChrome().at(-1)).toEqual({ action: "tab_switch", targetId: "t-c" });
    } finally { await screen.close(); await s.broker.close(); }
  });

  it("closes the tab in view, or every listed tab, and opens a new one at an address", async () => {
    const s = tabbed();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      let reading = await screen.observe(s.signal, { frame: true });
      await screen.execute({ kind: "tab_close", tab: "current" }, { readingId: reading.id }, s.signal);
      expect(s.sentToChrome().at(-1)).toEqual({ action: "tab_close", targetId: "t-b" });
      reading = await screen.observe(s.signal, { frame: true });
      await screen.execute({ kind: "tab_close", tab: "all" }, { readingId: reading.id }, s.signal);
      expect(s.sentToChrome().filter((action) => action.action === "tab_close").map((action) => action.targetId)).toEqual(["t-b", "t-a", "t-c"]);
      reading = await screen.observe(s.signal);
      await screen.execute({ kind: "tab_new", target: "https://new.example/" }, { readingId: reading.id }, s.signal);
      expect(s.sentToChrome().at(-1)).toEqual({ action: "tab_new", url: "https://new.example/" });
    } finally { await screen.close(); await s.broker.close(); }
  });

  it("can be closed by a Live Control run only: a Chat agent's run is refused before Chrome hears of it", async () => {
    const s = tabbed();
    const chat = { ownerId: "owner", chatId: "chat-1", runId: "run-chat", harness: "pi" as const };
    const chatRun = new AbortController();
    s.broker.openRun(chat, chatRun.signal);
    try {
      await expect(s.broker.execute(chat, { action: "tab_close", targetId: "t-a" } as never, chatRun.signal)).rejects.toMatchObject({ code: "invalid_action" });
      expect(s.sentToChrome()).toEqual([]);
    } finally { await s.broker.close(); }
  });

  it("refuses a tab number the model was never shown, and sends nothing", async () => {
    const s = tabbed();
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const reading = await screen.observe(s.signal, { frame: true });
      const before = s.sentToChrome().length;
      await expect(screen.execute({ kind: "tab_switch", tab: 9 }, { readingId: reading.id }, s.signal)).rejects.toMatchObject({ code: "no_tab" });
      expect(s.sentToChrome()).toHaveLength(before);
    } finally { await screen.close(); await s.broker.close(); }
  });
});

describe("a picture with a reading", () => {
  it("comes with the reading when asked for and leaves the reading usable", async () => {
    const s = setup();
    s.driver.execute.mockImplementation(async (input: { action: string }) => (input.action === "snapshot"
      ? { success: true, observationId: "obs-1", elements: [{ ref: "r1", role: "button", name: "Add" }] }
      : input.action === "capture" ? { success: true, frame: "AAAAAAAA" } : { success: true }));
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      expect((await screen.observe(s.signal)).frame).toBeUndefined();
      const reading = await screen.observe(s.signal, { frame: true });
      expect(reading.frame).toBe("AAAAAAAA");
      await screen.execute({ kind: "click", element: 0 }, { readingId: reading.id, element: reading.elements[0] }, s.signal);
      expect(s.sentToChrome().map((action) => action.action)).toEqual(["snapshot", "tabs", "snapshot", "capture", "click"]);
    } finally { await screen.close(); await s.broker.close(); }
  });
  it("still returns the reading when no picture can be taken", async () => {
    const s = setup();
    const { SharedBrowserError } = await import("../../../packages/gateway/src/shared-browser/broker.js");
    s.driver.execute.mockImplementation(async (input: { action: string }) => {
      if (input.action === "capture") throw new SharedBrowserError("invalid_action");
      return { success: true, observationId: "obs-1", elements: [{ ref: "r1", role: "button", name: "Add" }] };
    });
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const reading = await screen.observe(s.signal, { frame: true });
      expect(reading).toMatchObject({ id: "obs-1", elements: [{ index: 0, name: "Add" }] });
      expect(reading.frame).toBeUndefined();
    } finally { await screen.close(); await s.broker.close(); }
  });
});

describe("what the model is told about a control", () => {
  it("includes whether a box is ticked, under the role a person would call it", async () => {
    const s = setup();
    s.driver.execute.mockResolvedValueOnce({ success: true, observationId: "obs-1", title: "Tasks", elements: [
      { ref: "r1", role: "textbox", name: "Write spec", state: "checked" }, { ref: "r2", role: "textbox", name: "Review PR", state: "unchecked" },
      { ref: "r3", role: "button", name: "Save", state: "disabled" }, { ref: "r4", role: "textbox", name: "New task" },
    ] });
    const screen = createBrowserScreen({ broker: s.broker, ownerId: "owner", sessionId: "lc1" });
    try {
      const reading = await screen.observe(s.signal);
      expect(reading.elements).toEqual([
        { index: 0, role: "checkbox", name: "Write spec", state: "checked" }, { index: 1, role: "checkbox", name: "Review PR", state: "unchecked" },
        { index: 2, role: "button", name: "Save", state: "disabled" }, { index: 3, role: "textbox", name: "New task" },
      ]);
      expect(describeScreen(reading)).toContain('#0 checkbox "Write spec" (checked)\n#1 checkbox "Review PR" (unchecked)\n#2 button "Save" (disabled)\n#3 textbox "New task"');
    } finally { await screen.close(); await s.broker.close(); }
  });
});

describe("the Live Control runtime", () => {
  const model = async () => ({ sendAudio() {}, sendText() {}, sendToolResult() {}, close() {} });
  it("is unavailable, with the reason, until it is enabled and has a browser and a live model", () => {
    const s = setup();
    const base = { listApps: async () => [] };
    expect(createLiveControlRuntime({ ...base, enabled: false, ownerId: "owner", broker: s.broker, connectModel: model }).capabilities()).toEqual({ status: "unavailable", reason: "disabled", screens: [] });
    expect(createLiveControlRuntime({ ...base, enabled: true, ownerId: "owner", connectModel: model }).capabilities()).toEqual({ status: "unavailable", reason: "no_browser", screens: [] });
    expect(createLiveControlRuntime({ ...base, enabled: true, ownerId: "owner", broker: s.broker }).capabilities()).toEqual({ status: "unavailable", reason: "no_live_model", screens: [] });
    expect(createLiveControlRuntime({ ...base, enabled: true, ownerId: "owner", broker: s.broker, connectModel: model }).capabilities()).toEqual({ status: "ready", screens: ["matrix_browser", "mac"] });
  });

  it("gives the owner one session: a new one ends the old, and shutdown ends the last", async () => {
    const s = setup();
    const runtime = createLiveControlRuntime({ enabled: true, ownerId: "owner", broker: s.broker, connectModel: model, listApps: async () => [] });
    const firstFrames: unknown[] = [], secondFrames: unknown[] = [];
    try {
      const first = await runtime.open({ send: (frame) => firstFrames.push(frame) });
      await first!.start();
      const second = await runtime.open({ send: (frame) => secondFrames.push(frame) });
      await second!.start();
      expect(firstFrames.at(-1)).toEqual({ type: "ended", reason: "superseded" });
      expect(secondFrames.some((frame) => (frame as { type: string }).type === "ready")).toBe(true);
      await runtime.close();
      expect(secondFrames.at(-1)).toEqual({ type: "ended", reason: "shutdown" });
      expect(await runtime.open({ send() {} })).toBeUndefined();
      expect(runtime.isOwner("owner")).toBe(true);
      expect(runtime.isOwner("someone-else")).toBe(false);
    } finally { await s.broker.close(); }
  });
});

describe("Gemini Live as the live model", () => {
  it("hands Gemini the prompt and tools in its own schema spelling and maps its events back", async () => {
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const client = { connect: vi.fn(async () => {}), sendAudio: vi.fn(), sendText: vi.fn(), sendToolResponse: vi.fn(), close: vi.fn(),
      on: (name: string, handler: (...args: unknown[]) => void) => { handlers.set(name, handler); }, off() {}, transcript: "" };
    const createClient = vi.fn(() => client);
    const events = { toolCall: vi.fn(), caption: vi.fn(), audio: vi.fn(), interrupted: vi.fn(), closed: vi.fn() };
    const connect = createGeminiLiveModel({ connection: "key", model: "gemini-4-live", createClient });
    const session = await connect({ system: "PROMPT", events, tools: [{ name: "act", description: "Run", parameters: { type: "object", properties: { lines: { type: "array", items: { type: "string" } } }, required: ["lines"] } }] });
    expect(createClient).toHaveBeenCalledWith("key", "gemini-4-live", {
      systemInstruction: "PROMPT",
      tools: [{ functionDeclarations: [{ name: "act", description: "Run", parameters: { type: "OBJECT", properties: { lines: { type: "ARRAY", items: { type: "STRING" } } }, required: ["lines"] } }] }],
      silenceDurationMs: 600,
    });
    // The shorter wait is Live Control's own; voice chat and onboarding keep theirs.
    expect(buildSetupMessage("m", { silenceDurationMs: 400 }).setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs).toBe(400);
    expect(buildSetupMessage("m").setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs).toBe(1200);
    handlers.get("tool_call")!({ type: "tool_call", id: "c1", name: "act", args: { lines: ["click #1"] } });
    handlers.get("input_transcript")!({ type: "input_transcript", text: "add buy milk" });
    handlers.get("interrupted")!({ type: "interrupted" });
    expect(events.toolCall).toHaveBeenCalledWith({ id: "c1", name: "act", args: { lines: ["click #1"] } });
    expect(events.caption).toHaveBeenCalledWith("owner", "add buy milk");
    expect(events.interrupted).toHaveBeenCalledOnce();
    session.sendToolResult("c1", "act", { results: ["ok"] });
    expect(client.sendToolResponse).toHaveBeenCalledWith("c1", { results: ["ok"] });
    // A lost connection is reported once; closing it ourselves is not a loss.
    handlers.get("disconnected")!();
    handlers.get("disconnected")!();
    expect(events.closed).toHaveBeenCalledOnce();
    const again = await createGeminiLiveModel({ connection: "key", model: "m", createClient })({ system: "P", tools: [], events: { ...events, closed: vi.fn() } });
    again.close();
    expect(client.close).toHaveBeenCalledOnce();
  });
});

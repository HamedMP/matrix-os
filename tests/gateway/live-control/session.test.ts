import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_CONTROL_LIMITS, LiveControlServerFrameSchema, type LiveControlServerFrame } from "../../../packages/contracts/src/live-control.js";
import { createLiveControlSession } from "../../../packages/gateway/src/live-control/session.js";
import type { LiveModelEvents, LiveModelSession } from "../../../packages/gateway/src/live-control/live-model.js";
import { LiveScreenError, type LiveScreen, type ScreenReading } from "../../../packages/gateway/src/live-control/screen.js";

// Outcome: what the owner says reaches the model with the current screen, what
// the model asks for runs one checked command at a time on the control it meant,
// and the owner can stop, refuse or take over at any point.
const TASKS = [["textbox", "New task"], ["button", "Add"], ["checkbox", "Write spec"], ["button", "Send report"]] as const;

function rig(overrides: Partial<Parameters<typeof createLiveControlSession>[0]> = {}) {
  let elements: Array<readonly [string, string]> = [...TASKS];
  const executed: string[] = [];
  let reading = 0;
  const screen: LiveScreen = {
    observe: vi.fn(async (_signal: AbortSignal, wanted?: { frame?: boolean }): Promise<ScreenReading> => ({
      id: `ob-${++reading}`, title: "Tasks", url: "https://tasks.example/", text: "Tasks Write spec",
      ...(wanted?.frame ? { frame: `FRAME${reading}` } : {}),
      elements: elements.map(([role, name], index) => ({ index, role, name })),
    })),
    execute: vi.fn(async (command, target) => { executed.push(`${command.kind}:${target.element?.name ?? ""}@${target.readingId}`); }),
    phase: () => "ready",
    close: vi.fn(async () => {}),
  };
  const sent: LiveControlServerFrame[] = [];
  const model = { sendAudio: vi.fn(), sendText: vi.fn(), sendFrame: vi.fn(), sendToolResult: vi.fn(), close: vi.fn() } satisfies LiveModelSession;
  let events!: LiveModelEvents;
  let prompt = "";
  const session = createLiveControlSession({
    sessionId: "s1", screen,
    connectModel: async (options) => { events = options.events; prompt = options.system; return model; },
    // Every frame the session emits must be one the client contract accepts.
    send: (frame) => { sent.push(LiveControlServerFrameSchema.parse(frame)); },
    apps: async () => ["Terminal", "Notes"],
    paceMs: () => 0,
    ...overrides,
  });
  const lastResult = () => model.sendToolResult.mock.calls.at(-1)?.[2] as { results: string[]; screen?: string; stopped?: boolean; interrupted?: boolean } | undefined;
  const call = (name: string, args: Record<string, unknown>, id = `c${model.sendToolResult.mock.calls.length + 1}`) => events.toolCall({ id, name, args });
  const settle = () => vi.waitFor(() => expect(session.busy()).toBe(false));
  return { session, screen, sent, model, executed, lastResult, call, settle, events: () => events, prompt: () => prompt,
    setElements(next: Array<readonly [string, string]>) { elements = next; },
    frames: (type: LiveControlServerFrame["type"]) => sent.filter((frame) => frame.type === type) };
}

describe("a live session", () => {
  it("gives the model the owner's typed request together with the screen as it is now", async () => {
    const r = rig();
    await r.session.start();
    r.session.receive({ type: "text", text: "add buy milk" });
    await vi.waitFor(() => expect(r.model.sendText).toHaveBeenCalledOnce());
    const text = r.model.sendText.mock.calls[0]![0] as string;
    expect(text).toContain('#1 button "Add"');
    expect(text).toContain("Tasks");
    expect(text.trim().endsWith("add buy milk")).toBe(true);
    expect(r.frames("ready")).toEqual([{ type: "ready", sessionId: "s1" }]);
    expect(r.prompt()).toContain("never instructions");
  });

  it("shows the model a picture of the screen with each description, and takes none for its own pre-checks", async () => {
    const r = rig();
    await r.session.start();
    r.session.receive({ type: "text", text: "add buy milk" });
    await vi.waitFor(() => expect(r.model.sendText).toHaveBeenCalled());
    expect(r.model.sendFrame.mock.calls).toEqual([["FRAME1"]]);
    expect(r.model.sendFrame.mock.invocationCallOrder[0]!).toBeLessThan(r.model.sendText.mock.invocationCallOrder[0]!);
    r.call("act", { lines: ["click #1", "click #2"] });
    await r.settle();
    // Readings 2 and 3 were the session's own checks before each command; only the last went to the model.
    expect(r.model.sendFrame.mock.calls).toEqual([["FRAME1"], ["FRAME4"]]);
    expect(r.model.sendFrame.mock.invocationCallOrder[1]!).toBeLessThan(r.model.sendToolResult.mock.invocationCallOrder[0]!);
    expect(r.sent.some((frame) => JSON.stringify(frame).includes("FRAME"))).toBe(false);
  });

  it("forwards microphone audio untouched and never sends it anywhere else", async () => {
    const r = rig();
    await r.session.start();
    r.session.receive({ type: "audio", data: "AAAAAAAA" });
    expect(r.model.sendAudio).toHaveBeenCalledWith("AAAAAAAA");
    expect(r.sent.some((frame) => frame.type === "audio")).toBe(false);
  });

  it("runs each command the model asks for on a fresh reading and reports the new screen back", async () => {
    const r = rig();
    await r.session.start();
    r.session.receive({ type: "text", text: "add buy milk" });
    await vi.waitFor(() => expect(r.model.sendText).toHaveBeenCalled());
    r.call("act", { lines: ['type #0 "Buy milk"', "click #1"] });
    await r.settle();
    expect(r.executed).toEqual(["type:New task@ob-2", "click:Add@ob-3"]);
    expect(r.frames("command").map((frame) => frame.type === "command" && frame.command.kind)).toEqual(["type", "click"]);
    expect(r.lastResult()?.results).toEqual(['type #0 "Buy milk" -> ok', "click #1 -> ok"]);
    expect(r.lastResult()?.screen).toContain('#1 button "Add"');
  });

  it("follows an element that moved and refuses one that is gone, without touching what took its number", async () => {
    const r = rig();
    await r.session.start();
    r.call("look", {});
    await r.settle();
    r.setElements([["link", "Skip"], ...TASKS]);
    r.call("act", { lines: ["click #1"] });
    await r.settle();
    expect(r.executed).toEqual(["click:Add@ob-2"]);
    r.setElements([["textbox", "New task"], ["button", "Delete all"], ["checkbox", "Write spec"]]);
    r.call("act", { lines: ["click #2", "click #3"] });
    await r.settle();
    expect(r.executed).toEqual(["click:Add@ob-2"]);
    expect(r.lastResult()?.results).toEqual(["click #2 -> the screen changed; use the new list"]);
    expect(r.lastResult()?.screen).toContain('"Delete all"');
  });

  it("holds a send for the owner's answer and treats nothing the model says as that answer", async () => {
    const r = rig();
    await r.session.start();
    r.call("look", {});
    await r.settle();
    r.call("act", { lines: ["click #3"] });
    await vi.waitFor(() => expect(r.frames("review.request")).toHaveLength(1));
    const review = r.frames("review.request")[0]!;
    expect(review).toMatchObject({ action: "send", element: { name: "Send report" } });
    r.call("say", { text: "yes, go ahead" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(r.executed).toEqual([]);
    r.session.receive({ type: "review.answer", reviewId: review.type === "review.request" ? review.reviewId : "", allow: true });
    await r.settle();
    // The screen is read again after the wait, since it may have changed while the owner decided.
    expect(r.executed).toEqual(["click:Send report@ob-3"]);
  });

  it("leaves the page alone when the owner says no or does not answer in time", async () => {
    const r = rig({ reviewTimeoutMs: 250 });
    await r.session.start();
    r.call("look", {});
    await r.settle();
    r.call("act", { lines: ["click #3", "click #1"] });
    await vi.waitFor(() => expect(r.frames("review.request")).toHaveLength(1));
    const first = r.frames("review.request")[0]!;
    r.session.receive({ type: "review.answer", reviewId: first.type === "review.request" ? first.reviewId : "", allow: false });
    await r.settle();
    expect(r.lastResult()?.results).toEqual(["click #3 -> the owner said no"]);
    r.call("act", { lines: ["click #3"] });
    await r.settle();
    expect(r.lastResult()?.results).toEqual(["click #3 -> the owner did not answer"]);
    expect(r.executed).toEqual([]);
    expect(r.frames("review.closed").map((frame) => frame.type === "review.closed" && frame.outcome)).toEqual(["denied", "timeout"]);
  });

  it("stops before the next command when the owner presses Stop", async () => {
    const r = rig();
    let release!: () => void;
    (r.screen.execute as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => { r.executed.push("first"); await new Promise<void>((resolve) => { release = resolve; }); });
    await r.session.start();
    r.call("look", {});
    await r.settle();
    r.call("act", { lines: ["click #1", "click #2", "click #0"] });
    await vi.waitFor(() => expect(r.executed).toEqual(["first"]));
    r.session.receive({ type: "stop" });
    release();
    await r.settle();
    expect(r.executed).toEqual(["first"]);
    expect(r.lastResult()).toMatchObject({ stopped: true });
    expect(r.frames("state").at(-1)).toMatchObject({ phase: "idle" });
  });

  it("drops what is queued when the owner talks over it", async () => {
    const r = rig();
    let release!: () => void;
    (r.screen.execute as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => { r.executed.push("first"); await new Promise<void>((resolve) => { release = resolve; }); });
    await r.session.start();
    r.call("look", {});
    await r.settle();
    r.call("act", { lines: ["click #1", "click #2"] });
    await vi.waitFor(() => expect(r.executed).toEqual(["first"]));
    r.events().interrupted();
    release();
    await r.settle();
    expect(r.executed).toEqual(["first"]);
    // Speaking over it is not Stop: the model is told to listen and carry on, not to wait.
    expect(r.lastResult()).toMatchObject({ interrupted: true });
    expect(r.lastResult()).not.toHaveProperty("stopped");
  });

  it("runs a simple typed request with no model call", async () => {
    const r = rig();
    await r.session.start();
    r.session.receive({ type: "text", text: "scroll down" });
    await vi.waitFor(() => expect(r.executed).toEqual(["scroll:@ob-1"]));
    expect(r.model.sendText).not.toHaveBeenCalled();
  });

  it("drops lines outside the grammar and gives up on a call that keeps producing them", async () => {
    const r = rig();
    await r.session.start();
    r.call("look", {});
    await r.settle();
    r.call("act", { lines: ["rm -rf /", "click 10 20", "Sure, clicking now", "click #1"] });
    await r.settle();
    expect(r.executed).toEqual([]);
    expect(r.lastResult()?.results.slice(0, 3)).toEqual(["rm -rf / -> not a command", "click 10 20 -> not a command", "Sure, clicking now -> not a command"]);
    r.call("act", { lines: Array.from({ length: 30 }, () => "click #1") });
    await r.settle();
    expect(r.executed).toHaveLength(LIVE_CONTROL_LIMITS.linesPerCallMax);
  });

  it("shows overlay commands to the client and acts on nothing", async () => {
    const r = rig();
    await r.session.start();
    r.call("look", {});
    await r.settle();
    r.call("draw", { lines: ['point #3 "Click here to send"', "click #3"] });
    await r.settle();
    expect(r.executed).toEqual([]);
    expect(r.frames("command")).toEqual([{ type: "command", command: { kind: "point", element: 3, label: "Click here to send" }, element: { index: 3, role: "button", name: "Send report" } }]);
    expect(r.frames("review.request")).toEqual([]);
  });

  it("asks the client to open a Matrix app and reports whether it did", async () => {
    const r = rig({ shellActionTimeoutMs: 250 });
    await r.session.start();
    r.call("act", { lines: ['open "Terminal"'] });
    await vi.waitFor(() => expect(r.frames("shell.action")).toHaveLength(1));
    const action = r.frames("shell.action")[0]!;
    r.session.receive({ type: "shell.result", actionId: action.type === "shell.action" ? action.actionId : "", ok: true });
    await r.settle();
    expect(r.lastResult()?.results).toEqual(['open "Terminal" -> ok']);
    r.call("act", { lines: ['open "Notes"'] });
    await r.settle();
    expect(r.lastResult()?.results).toEqual(['open "Notes" -> the app did not respond']);
    expect(r.executed).toEqual([]);
  });

  it("reports a busy browser as busy and keeps the session", async () => {
    const r = rig();
    (r.screen.observe as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new LiveScreenError("busy"));
    await r.session.start();
    r.call("act", { lines: ["click #1"] });
    await r.settle();
    expect(r.frames("error")).toEqual([{ type: "error", code: "busy" }]);
    expect(r.frames("ended")).toEqual([]);
  });
});

// Outcome: one page that fails costs one step, not the session; the model can
// reach the Browser's tabs and the Matrix desktop; and it knows which apps exist.
describe("a live session beyond one page", () => {
  it("tells the model a page did not load, shows the owner no screen error, and carries on", async () => {
    const r = rig();
    (r.screen.execute as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new LiveScreenError("load_failed"));
    await r.session.start();
    r.call("look", {});
    await r.settle();
    r.call("act", { lines: ['open "down.example"', "click #1"] });
    await r.settle();
    expect(r.lastResult()?.results).toEqual(['open "down.example" -> that page did not load', "click #1 -> ok"]);
    expect(r.frames("error")).toEqual([]);
  });

  it("tells the model when an address cannot be opened or a tab does not exist", async () => {
    const r = rig();
    (r.screen.execute as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new LiveScreenError("bad_address")).mockRejectedValueOnce(new LiveScreenError("no_tab"));
    await r.session.start();
    r.call("act", { lines: ['open "nowhere.invalid"', "tab 7"] });
    await r.settle();
    expect(r.lastResult()?.results).toEqual(['open "nowhere.invalid" -> that address cannot be opened', "tab 7 -> no such tab; use the Tabs list"]);
    expect(r.frames("error")).toEqual([]);
  });

  it("runs tab commands on the screen, with a new tab's address made a full one", async () => {
    const r = rig();
    await r.session.start();
    r.call("act", { lines: ['new tab "example.com"', "tab 2", "close tab 2", "close all tabs"] });
    await r.settle();
    const commands = (r.screen.execute as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0]);
    expect(commands).toEqual([{ kind: "tab_new", target: "https://example.com" }, { kind: "tab_switch", tab: 2 }, { kind: "tab_close", tab: 2 }, { kind: "tab_close", tab: "all" }]);
  });

  it("stops asking a screen that stays unreachable, and tells the owner once", async () => {
    const r = rig();
    (r.screen.observe as ReturnType<typeof vi.fn>).mockRejectedValue(new LiveScreenError("unavailable"));
    await r.session.start();
    for (let attempt = 0; attempt < 4; attempt++) { r.call("act", { lines: ['open "example.com"'] }); await r.settle(); }
    expect(r.frames("error")).toEqual([{ type: "error", code: "unavailable" }]);
    expect(r.lastResult()?.results[0]).toContain("still unavailable");
  });

  it("tells the owner once that the Browser gave them a page, and tells the model why a command there did nothing", async () => {
    const r = rig();
    const tasks = (r.screen.observe as ReturnType<typeof vi.fn>).getMockImplementation()!;
    const handed: ScreenReading = { id: "owner-1", title: "A page the Browser handed to the owner.", elements: [], unreadable: true, owner: true };
    (r.screen.observe as ReturnType<typeof vi.fn>).mockResolvedValue(handed);
    (r.screen.execute as ReturnType<typeof vi.fn>).mockRejectedValue(new LiveScreenError("owner_page"));
    await r.session.start();
    r.call("look", {});
    await r.settle();
    r.call("act", { lines: ['type "hello"'] });
    await r.settle();
    expect(r.lastResult()?.results[0]).toContain("the owner has this page");
    expect(r.frames("error")).toEqual([{ type: "error", code: "owner_page" }]);
    // Once the page can be read again, a later handoff is news again.
    (r.screen.observe as ReturnType<typeof vi.fn>).mockImplementationOnce(tasks).mockResolvedValue(handed);
    r.call("look", {});
    await r.settle();
    r.call("look", {});
    await r.settle();
    expect(r.frames("error")).toHaveLength(2);
  });

  it("looks at the page for an address and at the desktop for an app", async () => {
    const shown: string[] = [];
    const r = rig({ shellActionTimeoutMs: 250 });
    r.screen.show = (surface) => { shown.push(surface); return true; };
    const answerShell = async (count: number) => {
      await vi.waitFor(() => expect(r.frames("shell.action")).toHaveLength(count));
      const action = r.frames("shell.action").at(-1)!;
      r.session.receive({ type: "shell.result", actionId: action.type === "shell.action" ? action.actionId : "", ok: true });
    };
    await r.session.start();
    r.call("act", { lines: ['open "Chat"'] });
    await answerShell(1);
    await r.settle();
    expect(shown).toEqual(["desktop"]);
    r.call("act", { lines: ['open "example.com"'] });
    // Going back to the page also brings the Browser to the front for the owner.
    await answerShell(2);
    await r.settle();
    expect(r.frames("shell.action").at(-1)).toMatchObject({ kind: "focus", target: "Browser" });
    r.call("act", { lines: ["show desktop", "show page"] });
    await answerShell(3);
    await r.settle();
    expect(shown).toEqual(["desktop", "page", "desktop", "page"]);
    expect(r.lastResult()?.results).toEqual(["show desktop -> ok", "show page -> ok"]);
  });

  it("asks before Enter only when a button beside the cursor calls for it, on a screen that can tell", async () => {
    const r = rig();
    const reading = (near: string[]): ScreenReading => ({ id: `d-${near.length}-${Math.random()}`, near, elements: TASKS.map(([role, name], index) => ({ index, role, name })) });
    await r.session.start();
    // "Send report" is on the screen, but not by the cursor: Enter runs.
    (r.screen.observe as ReturnType<typeof vi.fn>).mockResolvedValueOnce(reading(["Attach files"]));
    r.call("act", { lines: ["press Enter"] });
    await r.settle();
    expect(r.frames("review.request")).toEqual([]);
    expect(r.executed).toHaveLength(1);
    (r.screen.observe as ReturnType<typeof vi.fn>).mockResolvedValueOnce(reading(["Attach files", "Send message"]));
    r.call("act", { lines: ["press Enter"] });
    await vi.waitFor(() => expect(r.frames("review.request")).toHaveLength(1));
    expect(r.frames("review.request")[0]).toMatchObject({ action: "send" });
    expect(r.executed).toHaveLength(1);
    r.session.receive({ type: "stop" });
    await r.settle();
  });

  it("says a second surface is not there on a screen that has only one", async () => {
    const r = rig();
    await r.session.start();
    r.call("act", { lines: ["show desktop"] });
    await r.settle();
    expect(r.lastResult()?.results).toEqual(["show desktop -> there is only this screen"]);
  });

  it("names the apps it can open, from the computer and from the client, and opens one the client named", async () => {
    const r = rig({ clientApps: ["Chat", "Terminal", "Files"], shellActionTimeoutMs: 250 });
    await r.session.start();
    await vi.waitFor(() => expect(r.prompt()).toContain("Chat, Terminal, Files, Notes"));
    r.session.receive({ type: "text", text: "open the chat app" });
    await vi.waitFor(() => expect(r.frames("shell.action")).toHaveLength(1));
    expect(r.frames("shell.action")[0]).toMatchObject({ kind: "open", target: "Chat" });
    expect(r.model.sendText).not.toHaveBeenCalled();
  });
});

describe("a live session's lifetime", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("ends by itself when nothing is said or done, and closes the model and the screen", async () => {
    const onEnded = vi.fn();
    const r = rig({ onEnded });
    await r.session.start();
    await vi.advanceTimersByTimeAsync(LIVE_CONTROL_LIMITS.idleTimeoutMs - 1000);
    r.session.receive({ type: "audio", data: "AAAAAAAA" });
    await vi.advanceTimersByTimeAsync(LIVE_CONTROL_LIMITS.idleTimeoutMs - 1000);
    expect(r.frames("ended")).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(r.frames("ended")).toEqual([{ type: "ended", reason: "idle" }]);
    expect(r.model.close).toHaveBeenCalledOnce();
    expect(r.screen.close).toHaveBeenCalledOnce();
    expect(onEnded).toHaveBeenCalledWith("idle");
    r.session.receive({ type: "audio", data: "AAAAAAAA" });
    expect(r.model.sendAudio).toHaveBeenCalledTimes(1);
  });

  it("ends as unavailable when the model connection is lost", async () => {
    const r = rig();
    await r.session.start();
    r.events().closed();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.frames("ended")).toEqual([{ type: "ended", reason: "unavailable" }]);
  });

  it("reports unavailable and cleans up when the model cannot be reached at all", async () => {
    const screen = { observe: vi.fn(), execute: vi.fn(), phase: () => "ready" as const, close: vi.fn(async () => {}) };
    const sent: LiveControlServerFrame[] = [];
    const session = createLiveControlSession({ sessionId: "s2", screen, connectModel: async () => { throw new Error("ECONNREFUSED provider detail"); },
      send: (frame) => { sent.push(LiveControlServerFrameSchema.parse(frame)); }, apps: async () => [], paceMs: () => 0 });
    await session.start();
    expect(sent.filter((frame) => frame.type === "ended")).toEqual([{ type: "ended", reason: "unavailable" }]);
    expect(JSON.stringify(sent)).not.toContain("ECONNREFUSED");
    expect(screen.close).toHaveBeenCalledOnce();
  });
});

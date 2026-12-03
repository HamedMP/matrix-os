// @vitest-environment jsdom
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  APP_OS_CLOSE_REASONS, APP_OS_ERROR_CODES, APP_OS_OPERATIONS, APP_OS_STREAMS_PER_DOCUMENT, AppOsError, AppOsScopeSchema, MAX_APP_OS_SEND_BYTES,
  appOsFailure, appOsUtf8Bytes, createMatrixAppOs,
  type AppOsErrorCode, type AppOsOperationState, type AppOsSubscribeName, type AppOsTransport,
} from "@matrix-os/contracts/app-os";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FitAddon } from "@xterm/addon-fit";
import React, { StrictMode } from "react";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../examples/apps/terminal-lite/src/App";
import { ATTACH_ERROR_COPY, ATTACH_STATE_COPY, CLOSE_COPY, ERROR_COPY, INPUT_REFUSED, MISSING_API, OPENING, NO_TABS, PASTE_TOO_LARGE } from "../../examples/apps/terminal-lite/src/copy";
import { MAX_PASTE_FRAMES, MAX_SEND_BYTES, splitInput } from "../../examples/apps/terminal-lite/src/split-input";

const APP_DIR = resolve("examples/apps/terminal-lite");
const emulators = vi.hoisted(() => [] as { write(data: string): void; input(data: string, user?: boolean): void; disposed: boolean; screen(): string }[]);

/** The real xterm. This only remembers each instance and whether it was disposed. */
vi.mock("@xterm/xterm", async (original) => {
  const real = await original<typeof import("@xterm/xterm")>();
  return { ...real, Terminal: class extends real.Terminal {
    disposed = false;
    constructor(options?: ConstructorParameters<typeof real.Terminal>[0]) { super(options); emulators.push(this); }
    dispose() { this.disposed = true; super.dispose(); }
    screen() {
      const { active } = this.buffer;
      return Array.from({ length: active.length }, (_, line) => active.getLine(line)?.translateToString(true) ?? "").join("\n").trimEnd();
    }
  } };
});

const WORKSPACE = `tws_${"1".repeat(32)}`;
const ref = (digit: string) => ({ workspaceId: WORKSPACE, tabId: `tt_${digit.repeat(32)}` });
const tab = (name: string, digit: string) => ({ ref: ref(digit), name, status: "running" });
const listOf = (...tabs: ReturnType<typeof tab>[]) => ({ workspaces: [{ id: WORKSPACE, scope: "main", status: "running", tabs }] });

interface FakeStream {
  operation: AppOsSubscribeName;
  input: Record<string, unknown>;
  sent: Record<string, unknown>[];
  open: boolean;
  /** Another viewer has the input. The gateway may not have said so: a holder can also expire. */
  lostLease: boolean;
  event(event: unknown): void;
  end(reason: string): void;
}

/** A host that accepts only what the registry's schemas accept, in both directions. */
function installMatrix() {
  const streams: FakeStream[] = [];
  const fake = {
    streams,
    list: listOf(tab("build", "a"), tab("server", "b")) as unknown,
    listError: null as AppOsErrorCode | null,
    eventsError: null as AppOsErrorCode | null,
    /** Runs before the list answers. */
    beforeList: null as Promise<void> | null,
    states: {} as Record<string, AppOsOperationState>,
    attachError: null as AppOsErrorCode | null,
    /** Runs while the owner reads the approval prompt. */
    beforeOpen: null as Promise<void> | null,
    /** Runs between the terminal's first frame and the gateway's decision who has the input. */
    beforeRole: null as Promise<void> | null,
    ownership: "writer",
    nextSeq: 5,
    calls: [] as string[],
    /** Attaches that reached the host, also while the owner has not answered. */
    opening: 0,
    open: () => streams.filter((stream) => stream.open),
    attachments: () => streams.filter((stream) => stream.operation === "terminal.tab.attach"),
  };
  const transport: AppOsTransport = {
    async describe() {
      // A newer gateway names operations this client has no types for.
      return { version: 1, operations: ["terminal.later.thing", ...Object.keys(APP_OS_OPERATIONS)].map((name) => ({ name, state: fake.states[name] ?? "available" })) };
    },
    async call(operation, input) {
      fake.calls.push(operation);
      if (operation !== "terminal.tabs.list") throw new Error(`Unexpected call ${operation}`);
      APP_OS_OPERATIONS[operation].input.parse(input);
      const { listError } = fake;
      if (fake.beforeList) await fake.beforeList;
      if (listError) return appOsFailure(listError as "busy");
      return { ok: true, result: APP_OS_OPERATIONS[operation].output.parse(fake.list) };
    },
    async open(operation, input, handlers) {
      const definition = APP_OS_OPERATIONS[operation as AppOsSubscribeName];
      definition.input.parse(input);
      const attaching = operation === "terminal.tab.attach";
      if (operation === "terminal.events" && fake.eventsError) throw new AppOsError(fake.eventsError);
      if (attaching) fake.opening++;
      if (attaching && fake.beforeOpen) await fake.beforeOpen;
      if (attaching && fake.attachError) throw new AppOsError(fake.attachError);
      if (fake.open().length >= APP_OS_STREAMS_PER_DOCUMENT) throw new AppOsError("busy");
      const stream: FakeStream = {
        operation: operation as AppOsSubscribeName, input: input as Record<string, unknown>, sent: [], open: true, lostLease: false,
        event: (event) => {
          const parsed = definition.event.parse(event) as { type: string; code?: string };
          // `terminal-stream.ts` maps a native `conflict` to `busy`; only an authorizer answers `conflict`.
          expect(["conflict", "approval_required"]).not.toContain(parsed.code);
          if (parsed.type === "lease-revoked") stream.lostLease = true;
          handlers.onEvent(parsed);
        },
        end: (reason) => { stream.open = false; handlers.onClose(reason); },
      };
      streams.push(stream);
      // As in `tab-session.ts`: an app first observes, and hears of its role in a second frame.
      const attached = (ownership: string) => { if (stream.open) stream.event({ type: "attached", canonicalSize: { cols: 80, rows: 24 }, nextSeq: fake.nextSeq, ownership }); };
      const { beforeRole, ownership } = fake;
      if (attaching) queueMicrotask(() => {
        attached("observer");
        if (beforeRole) void beforeRole.then(() => { act(() => { attached(ownership); }); });
        else attached(ownership);
      });
      return {
        send(frame) {
          if (!("send" in definition)) throw new Error("This stream takes no input");
          expect(appOsUtf8Bytes(JSON.stringify(frame))).toBeLessThanOrEqual(MAX_APP_OS_SEND_BYTES);
          const parsed = definition.send.parse(frame);
          stream.sent.push(parsed);
          // As in `tab-session.ts`: a soft resize is allowed without the lease, input is `read_only`, sent as `busy`.
          if (stream.lostLease && parsed.type !== "resize") queueMicrotask(() => { act(() => { stream.event({ type: "error", code: "busy", message: "" }); }); });
        },
        close() { stream.open = false; },
      };
    },
  };
  window.MatrixOS = createMatrixAppOs(transport) as unknown as Window["MatrixOS"];
  return fake;
}
type Fake = ReturnType<typeof installMatrix>;

const alertText = async (text: string) => { await waitFor(() => expect(screen.getAllByRole("alert").map((node) => node.textContent)).toContain(text)); };
async function openTab(fake: Fake, name = "build"): Promise<FakeStream> {
  const before = fake.attachments().length;
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(name) }));
  await waitFor(() => expect(fake.attachments()).toHaveLength(before + 1));
  await screen.findByText(fake.ownership === "writer" ? "You are typing in this terminal." : /You are watching/);
  return fake.attachments().at(-1)!;
}
const emit = (stream: FakeStream, event: unknown) => act(async () => { stream.event(event); });
const snapshot = (seq: number, ansi: string) => ({ type: "snapshot", canonicalSize: { cols: 80, rows: 24 }, seq, ansi, viewport: { top: 0, rows: 24 } });
const type = (text: string) => act(async () => { emulators.at(-1)!.input(text, true); });
const resizes = (stream: FakeStream) => stream.sent.filter((frame) => frame.type === "resize").map((frame) => frame.size);
const paneSize = (cols: number, rows: number) => { vi.spyOn(FitAddon.prototype, "proposeDimensions").mockReturnValue({ cols, rows }); };
const typed = (stream: FakeStream) => stream.sent.filter((frame) => frame.type === "input").map((frame) => frame.data).join("");

const resizers = new Set<() => void>();
const schemeListeners = new Set<unknown>();

beforeEach(() => {
  emulators.length = 0;
  // jsdom keeps every sheet xterm ever wrote, and each later style lookup gets slower. No test needs them.
  const create = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((name: string) => create(name === "style" ? "template" : name));
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly callback: () => void) {}
    observe() { resizers.add(this.callback); }
    unobserve() {}
    disconnect() { resizers.delete(this.callback); }
  });
  vi.stubGlobal("matchMedia", () => ({
    matches: false, addListener() {}, removeListener() {},
    addEventListener: (_type: string, listener: unknown) => { schemeListeners.add(listener); },
    removeEventListener: (_type: string, listener: unknown) => { schemeListeners.delete(listener); },
  }));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.MatrixOS;
});

describe("Terminal Lite before a terminal is open", () => {
  it("says that Matrix is too old when the API is missing", async () => {
    render(<App />);
    await alertText(MISSING_API);
  });

  it.each(APP_OS_ERROR_CODES)("explains a list refused with %s", async (code) => {
    const fake = installMatrix();
    fake.listError = code;
    render(<App />);
    await alertText(ERROR_COPY[code]);
    const final = ["conflict", "undeclared", "denied"].includes(code);
    expect(screen.queryAllByRole("button", { name: "Try again" })).toHaveLength(final ? 0 : 1);
    if (final) return;
    fake.listError = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /build/ })).toBeTruthy();
  });

  it("uses the agreed words for a replaced app", () => {
    expect([ERROR_COPY.conflict, ATTACH_ERROR_COPY.conflict, CLOSE_COPY.conflict]).toEqual(Array(3).fill("This app was updated. Reload it."));
  });

  it("lists terminals without opening one or asking for approval", async () => {
    const fake = installMatrix();
    fake.states["terminal.tab.attach"] = "needs_approval";
    render(<App />);
    const main = await screen.findByRole("region", { name: "Main" });
    expect(within(main).getAllByRole("button").map((node) => node.textContent)).toEqual(["buildRunning", "serverRunning"]);
    expect(await screen.findByText(ATTACH_STATE_COPY.needs_approval)).toBeTruthy();
    expect(fake.attachments()).toEqual([]);
    expect(fake.calls).not.toContain("permissions.request");
  });

  it.each(["undeclared", "denied", "unavailable"] as const)("says so when opening is %s", async (state) => {
    installMatrix().states["terminal.tab.attach"] = state;
    render(<App />);
    expect(await screen.findByText(ATTACH_STATE_COPY[state])).toBeTruthy();
  });

  it("explains an empty list and fills it from terminal events", async () => {
    const fake = installMatrix();
    fake.list = listOf();
    render(<App />);
    expect(await screen.findByText(NO_TABS)).toBeTruthy();
    fake.list = listOf(tab("deploy", "c"));
    await emit(fake.streams.find(({ operation }) => operation === "terminal.events")!, {
      type: "event", seq: 1, event: { kind: "created", ref: ref("c"), tab: { ref: ref("c"), name: "deploy", state: "live" } },
    });
    expect(await screen.findByRole("button", { name: /deploy/ })).toBeTruthy();
  });

  it("offers a refresh when events stop, and says when the app was replaced", async () => {
    const fake = installMatrix();
    render(<App />);
    await screen.findByRole("button", { name: /build/ });
    await act(async () => { fake.open()[0]!.end("unavailable"); });
    await alertText("This list stopped updating.");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(fake.open()).toHaveLength(1));
    // Final for this document, whatever a list would answer.
    await act(async () => { fake.open()[0]!.end("conflict"); });
    await alertText("This app was updated. Reload it.");
    const calls = fake.calls.length;
    await new Promise((done) => setTimeout(done, 350));
    expect(fake.calls).toHaveLength(calls);
    expect(screen.getAllByRole("alert").map((node) => node.textContent)).toEqual(["This app was updated. Reload it."]);
  });
});

describe("Terminal Lite with a terminal open", () => {
  it("attaches in control mode, shows output and sends input", async () => {
    const fake = installMatrix();
    render(<App />);
    const stream = await openTab(fake);
    expect(stream.input).toEqual({ ref: ref("a"), mode: "control", cols: 80, rows: 24 });
    await emit(stream, snapshot(4, "$ "));
    await emit(stream, { type: "output", seq: 5, data: "hello" });
    await waitFor(() => expect(emulators.at(-1)!.screen()).toBe("$ hello"));
    await type("ls\r");
    expect(stream.sent.filter((frame) => frame.type === "input")).toEqual([{ type: "input", data: "ls\r" }]);
  });

  it("never turns output into HTML or a log entry", async () => {
    const fake = installMatrix();
    const logs = (["log", "info", "error", "debug"] as const).map((name) => vi.spyOn(console, name));
    const { container } = render(<App />);
    const stream = await openTab(fake);
    const write = vi.spyOn(emulators.at(-1)!, "write");
    await emit(stream, snapshot(0, "<img src=x onerror=alert(1)>"));
    await emit(stream, { type: "output", seq: 1, data: "<b data-injected>bold</b>" });
    expect(write.mock.calls.map(([data]) => data).filter(Boolean)).toEqual(["\u001bc<img src=x onerror=alert(1)>", "<b data-injected>bold</b>"]);
    await waitFor(() => expect(emulators.at(-1)!.screen()).toContain("<img src=x onerror=alert(1)><b data-injected>"));
    expect(container.querySelector("img, b")).toBeNull();
    expect(JSON.stringify([...logs, vi.mocked(console.warn)].flatMap((log) => log.mock.calls))).not.toContain("onerror");
    for (const file of readdirSync(`${APP_DIR}/src`)) {
      expect(readFileSync(`${APP_DIR}/src/${file}`, "utf8"), file).not.toMatch(/innerHTML|insertAdjacentHTML|localStorage|\bfetch\(/);
    }
  });

  it("logs nothing of malformed output", async () => {
    const fake = installMatrix();
    render(<App />);
    const stream = await openTab(fake);
    const logs = (["log", "info", "warn", "error", "debug", "trace"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
    for (const log of logs) log.mockClear();
    await emit(stream, { type: "output", seq: 1, data: "\u001b[31\u00e9 \u001b[7331\u0080\u001b[0mafter" });
    await waitFor(() => expect(emulators.at(-1)!.screen()).toContain("after"));
    expect(logs.flatMap((log) => log.mock.calls)).toEqual([]);
  });

  it.each(APP_OS_ERROR_CODES)("explains an attach refused with %s", async (code) => {
    const fake = installMatrix();
    fake.attachError = code;
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /build/ }));
    await alertText(ATTACH_ERROR_COPY[code]);
    expect(screen.queryAllByRole("button", { name: "Try again" }))
      .toHaveLength(["conflict", "undeclared", "denied", "not_found"].includes(code) ? 0 : 1);
  });

  it.each(APP_OS_CLOSE_REASONS)("explains a stream closed with %s", async (reason) => {
    const fake = installMatrix();
    render(<App />);
    const stream = await openTab(fake);
    if (reason === "ended") await emit(stream, { type: "exit", exitCode: 2 });
    await act(async () => { stream.end(reason); });
    expect(await screen.findByText(CLOSE_COPY[reason] + (reason === "ended" ? " Exit code 2." : ""))).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: "Reconnect" })).toHaveLength(["ended", "conflict", "denied"].includes(reason) ? 0 : 1);
    await type("x");
    expect(typed(stream)).toBe("");
  });

  it("resumes a dropped stream from the next output, only when asked", async () => {
    const fake = installMatrix();
    render(<App />);
    const first = await openTab(fake);
    await emit(first, snapshot(4, "one"));
    await emit(first, { type: "output", seq: 5, data: " two" });
    await act(async () => { first.end("unavailable"); });
    expect(fake.attachments()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await screen.findByText("You are typing in this terminal.");
    const second = fake.attachments()[1]!;
    expect(second.input).toMatchObject({ mode: "control", fromSeq: 6 });
    // Nothing is lost while the gateway has no newer screen, and a snapshot replaces instead of repeating.
    await emit(second, { type: "output", seq: 6, data: " three" });
    await waitFor(() => expect(emulators.at(-1)!.screen()).toBe("one two three"));
    await emit(second, snapshot(8, "one two three four"));
    await waitFor(() => expect(emulators.at(-1)!.screen()).toBe("one two three four"));
    expect(emulators).toHaveLength(1);
  });

  it("stops typing when another window takes over, and takes over only when asked", async () => {
    const fake = installMatrix();
    render(<App />);
    const first = await openTab(fake);
    await emit(first, { type: "output", seq: 9, data: "x" });
    await emit(first, { type: "lease-revoked" });
    expect(screen.getByText(/You are watching/)).toBeTruthy();
    await type("secret");
    act(() => { for (const resize of resizers) resize(); });
    await new Promise((done) => setTimeout(done, 200));
    expect(typed(first)).toBe("");
    expect(resizes(first)).toEqual([{ cols: 80, rows: 24 }]);
    expect(fake.attachments()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    await screen.findByText("You are typing in this terminal.");
    const second = fake.attachments()[1]!;
    expect(second.input).toMatchObject({ mode: "control", fromSeq: 10 });
    expect(first.open).toBe(false);
    await type("ok");
    expect([typed(first), typed(second)]).toEqual(["", "ok"]);
  });

  it("shows that it is watching when it attached as an observer", async () => {
    const fake = installMatrix();
    fake.ownership = "observer";
    render(<App />);
    const stream = await openTab(fake);
    expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
    await type("x");
    expect(stream.sent).toEqual([]);
  });

  it("offers to take over when the gateway refuses its input, until the owner does", async () => {
    const fake = installMatrix();
    render(<App />);
    const first = await openTab(fake);
    first.lostLease = true;
    await type("x");
    await alertText(INPUT_REFUSED);
    // More typing cannot hide the way out, even before its own answer. A refusal does not say who has the input.
    first.lostLease = false;
    await type("y");
    await alertText(INPUT_REFUSED);
    expect(screen.queryByText(/You are watching/)).toBeNull();
    expect(fake.attachments()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    await screen.findByText("You are typing in this terminal.");
    await type("ok");
    expect(typed(fake.attachments()[1]!)).toBe("ok");
    expect(screen.queryByText(INPUT_REFUSED)).toBeNull();
  });

  it("splits a large paste into frames that arrive complete and in order", async () => {
    const fake = installMatrix();
    render(<App />);
    const stream = await openTab(fake);
    const paste = `\u001b[200~${"ok \u001b \"quoted\" 👩‍💻 é\n".repeat(6_000)}\u001b[201~`;
    await type(paste);
    expect(stream.sent.filter((frame) => frame.type === "input").length).toBeGreaterThan(1);
    expect(typed(stream)).toBe(paste);
  });

  it("refuses a paste the stream could not carry, sends none of it, and goes on", async () => {
    const fake = installMatrix();
    render(<App />);
    const stream = await openTab(fake);
    await type("x".repeat(MAX_SEND_BYTES * MAX_PASTE_FRAMES));
    await alertText(PASTE_TOO_LARGE);
    expect(typed(stream)).toBe("");
    await type("y");
    expect(typed(stream)).toBe("y");
    expect(screen.queryByText(PASTE_TOO_LARGE)).toBeNull();
  });

  it("asks for the size the pane has when it becomes the writer", async () => {
    const fake = installMatrix();
    let approve = () => {};
    fake.beforeOpen = new Promise((done) => { approve = done; });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /build/ }));
    await waitFor(() => expect(fake.opening).toBe(1));
    // The pane changes while the owner reads the prompt.
    paneSize(120, 40);
    act(() => { for (const resize of resizers) resize(); });
    await new Promise((done) => setTimeout(done, 200));
    await act(async () => { approve(); });
    await screen.findByText("You are typing in this terminal.");
    const first = fake.attachments()[0]!;
    expect(first.input).toMatchObject({ cols: 80, rows: 24 });
    expect(resizes(first)).toEqual([{ cols: 120, rows: 40 }]);
  });

  it("asks for a new size when the pane changes, and draws the gateway's grid", async () => {
    const fake = installMatrix();
    render(<App />);
    const stream = await openTab(fake);
    paneSize(90, 20);
    act(() => { for (const resize of resizers) resize(); });
    await waitFor(() => expect(stream.sent).toContainEqual({ type: "resize", size: { cols: 90, rows: 20 }, mode: "soft" }));
    await emit(stream, { type: "canonical-size", canonicalSize: { cols: 100, rows: 30 } });
    await waitFor(() => expect(emulators.at(-1)).toMatchObject({ cols: 100, rows: 30 }));
  });

  it("draws output in the grid it was written for, before and after a resize", async () => {
    const fake = installMatrix();
    render(<App />);
    const stream = await openTab(fake);
    await act(async () => {
      // The cursor stops at the last column of the grid that is current.
      stream.event({ type: "output", seq: 5, data: "\u001b[999CA\r\n" });
      stream.event({ type: "canonical-size", canonicalSize: { cols: 100, rows: 30 } });
      stream.event({ type: "output", seq: 6, data: "\u001b[999CB\r\n" });
      stream.event({ type: "canonical-size", canonicalSize: { cols: 120, rows: 30 } });
      stream.event({ type: "output", seq: 7, data: "\u001b[999CC" });
    });
    await waitFor(() => expect(emulators.at(-1)!.screen()).toContain("C"));
    expect(emulators.at(-1)!.screen().split("\n").map((line) => line.length)).toEqual([80, 100, 120]);
  });

  it("gives the keyboard a way out of the terminal", async () => {
    const fake = installMatrix();
    const { container } = render(<App />);
    await openTab(fake);
    const input = container.querySelector("textarea")!;
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "L", code: "KeyL", keyCode: 76, ctrlKey: true, shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
  });
});

describe("Terminal Lite after the app was replaced", () => {
  const UPDATED = "This app was updated. Reload it.";
  const shown: [string, (fake: Fake) => Promise<void>][] = [
    ["the first list", async (fake) => { fake.listError = "conflict"; render(<App />); }],
    ["a later list, with a terminal open", async (fake) => {
      render(<App />);
      await openTab(fake);
      fake.listError = "conflict";
      await act(async () => { fake.streams[0]!.end("unavailable"); });
    }],
    ["a list that a refresh overtook", async (fake) => {
      render(<App />);
      await screen.findByRole("button", { name: /build/ });
      await act(async () => { fake.open()[0]!.end("unavailable"); });
      let answer = () => {};
      fake.beforeList = new Promise((done) => { answer = done; });
      fake.listError = "conflict";
      const calls = fake.calls.length;
      await waitFor(() => expect(fake.calls.length).toBe(calls + 1));
      fake.beforeList = null;
      fake.listError = null;
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      await waitFor(() => expect(fake.calls.length).toBe(calls + 2));
      await act(async () => { answer(); });
    }],
    ["refused events", async (fake) => { fake.eventsError = "conflict"; render(<App />); }],
    ["closed events", async (fake) => {
      render(<App />);
      await openTab(fake);
      await act(async () => { fake.streams[0]!.end("conflict"); });
    }],
    ["a refused attach", async (fake) => {
      fake.attachError = "conflict";
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: /build/ }));
    }],
    ["a closed terminal", async (fake) => {
      render(<App />);
      const stream = await openTab(fake);
      await act(async () => { stream.end("conflict"); });
    }],
  ];

  it.each(shown)("only asks for a reload, for good, on conflict from %s", async (_source, replace) => {
    const fake = installMatrix();
    await replace(fake);
    await alertText(UPDATED);
    // Everything else answers again, as a host that does not remember the conflict would.
    fake.listError = fake.eventsError = fake.attachError = null;
    const before = [fake.calls.length, fake.streams.length, fake.opening];
    await new Promise((done) => setTimeout(done, 350));
    expect(screen.getAllByRole("alert").map((node) => node.textContent)).toEqual([UPDATED]);
    // No stale list to open a terminal from, and no way back to one.
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect([fake.calls.length, fake.streams.length, fake.opening]).toEqual(before);
    expect(fake.open()).toEqual([]);
  });
});

describe("Terminal Lite cleanup", () => {
  it("detaches from one terminal before it shows another", async () => {
    const fake = installMatrix();
    render(<App />);
    const first = await openTab(fake, "build");
    const second = await openTab(fake, "server");
    expect([first.open, second.open, second.input.ref]).toEqual([false, true, ref("b")]);
    expect(second.input).not.toHaveProperty("fromSeq");
    await emit(first, { type: "output", seq: 1, data: "late" });
    expect(emulators.at(-1)!.screen()).toBe("");
  });

  it.each(["first open", "take over"])("cannot be left while a %s is pending", async (kind) => {
    const fake = installMatrix();
    render(<App />);
    if (kind === "take over") await emit(await openTab(fake), { type: "lease-revoked" });
    const before = fake.opening;
    let approve = () => {};
    fake.beforeOpen = new Promise((done) => { approve = done; });
    fireEvent.click(await screen.findByRole("button", { name: kind === "take over" ? "Take over" : /build/ }));
    await waitFor(() => expect(fake.opening).toBe(before + 1));
    expect(screen.getByText(OPENING)).toBeTruthy();
    const ways = ["Close", /build/, /server/].map((name) => screen.getByRole<HTMLButtonElement>("button", { name }));
    expect(ways.map(({ disabled }) => disabled)).toEqual([true, true, true]);
    for (const way of ways) fireEvent.click(way);
    expect(screen.getByRole("region", { name: "Terminal build" }).getAttribute("aria-busy")).toBe("true");
    await act(async () => { approve(); });
    await screen.findByText("You are typing in this terminal.");
    expect(fake.opening).toBe(before + 1);
    expect(ways.map(({ disabled }) => disabled)).toEqual([false, false, false]);
    fireEvent.click(ways[0]!);
    await waitFor(() => expect(fake.attachments().filter(({ open }) => open)).toEqual([]));
  });

  it.each<[string, (stream: FakeStream, decide: () => void) => void, RegExp]>([
    ["reports the writer", (_stream, decide) => { decide(); }, /^You are typing/],
    ["reports that another window kept the input", (_stream, decide) => { decide(); }, /You are watching/],
    ["says that another window took the input", (stream) => { stream.event({ type: "lease-revoked" }); }, /You are watching/],
    ["closes the stream", (stream) => { stream.end("unavailable"); }, /connection to Matrix was lost/],
  ])("stays pending after the first frame of an attach until the gateway %s", async (_name, settle, text) => {
    const fake = installMatrix();
    fake.ownership = text.source.includes("watching") ? "observer" : "writer";
    let decide = () => {};
    fake.beforeRole = new Promise((done) => { decide = done; });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /build/ }));
    await waitFor(() => expect(fake.attachments()).toHaveLength(1));
    const stream = fake.attachments()[0]!;
    await emit(stream, snapshot(4, "shown meanwhile"));
    await waitFor(() => expect(emulators.at(-1)!.screen()).toBe("shown meanwhile"));
    expect(screen.getByText(OPENING)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
    const ways = ["Close", /build/, /server/].map((name) => screen.getByRole<HTMLButtonElement>("button", { name }));
    expect(ways.map(({ disabled }) => disabled)).toEqual([true, true, true]);
    await type("x");
    expect(stream.sent).toEqual([]);
    await act(async () => { settle(stream, decide); });
    expect(await screen.findByText(text)).toBeTruthy();
    expect(ways.map(({ disabled }) => disabled)).toEqual([false, false, false]);
  });

  it("can be left after a refusal", async () => {
    const fake = installMatrix();
    fake.attachError = "denied";
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /build/ }));
    await alertText(ATTACH_ERROR_COPY.denied);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(await screen.findByText("Choose a terminal to open it.")).toBeTruthy();
  });

  it("closes a terminal whose approval arrives after the app unmounted", async () => {
    const fake = installMatrix();
    let approve = () => {};
    fake.beforeOpen = new Promise((done) => { approve = done; });
    const { unmount } = render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /build/ }));
    await waitFor(() => expect(fake.opening).toBe(1));
    unmount();
    approve();
    await waitFor(() => expect(fake.attachments()).toHaveLength(1));
    await waitFor(() => expect(fake.attachments()[0]!.open).toBe(false));
  });

  it("leaves no stream, observer, listener or emulator after it unmounts", async () => {
    const fake = installMatrix();
    const { unmount } = render(<StrictMode><App /></StrictMode>);
    fireEvent.click(await screen.findByRole("button", { name: /build/ }));
    await screen.findByText("You are typing in this terminal.");
    await waitFor(() => expect(fake.open()).toHaveLength(2));
    // StrictMode mounts twice. A second attach would take the input from the first.
    expect(fake.opening).toBe(1);
    unmount();
    await waitFor(() => expect(fake.open()).toEqual([]));
    expect([resizers.size, schemeListeners.size]).toEqual([0, 0]);
    expect(emulators.every(({ disposed }) => disposed)).toBe(true);
  });
});

describe("Terminal Lite package", () => {
  it("splits by the published limit", () => {
    expect(MAX_SEND_BYTES).toBe(MAX_APP_OS_SEND_BYTES);
    const full = "x".repeat(MAX_SEND_BYTES - JSON.stringify({ type: "input", data: "" }).length);
    expect(splitInput(full)).toEqual([full]);
    expect(splitInput(`${full}x`)).toEqual([full, "x"]);
    for (let offset = 0; offset < 12; offset++) {
      const text = "x".repeat(offset) + "👩‍💻".repeat(20);
      const parts = splitInput(text, 60)!;
      expect(parts.join("")).toBe(text);
      // Half of a surrogate pair would reach the terminal as a replacement character.
      for (const part of parts) expect(new TextDecoder().decode(new TextEncoder().encode(part))).toBe(part);
    }
  });

  it("reads no more of a paste than it can send", () => {
    let read = 0;
    const paste = (character: string, length: number) => {
      read = 0;
      return { length, *[Symbol.iterator]() { for (let index = 0; index < length; index++) { read++; yield character; } } } as unknown as string;
    };
    // Every character costs at least a byte, so the length alone can be too much.
    expect(splitInput(paste("x", MAX_SEND_BYTES * MAX_PASTE_FRAMES))).toBeNull();
    expect(read).toBe(0);
    // ESC costs six bytes, so here only the ninth frame shows it. 5 fit into 60 bytes with their envelope.
    const fits = MAX_PASTE_FRAMES * 5;
    expect(splitInput(paste("\u001b", fits), 60)).toHaveLength(MAX_PASTE_FRAMES);
    expect(splitInput(paste("\u001b", fits + 100), 60)).toBeNull();
    expect(read).toBe(fits + 1);
  });

  it("runs the guide's first example: the owner selects a tab, and sends input separately", async () => {
    const guide = readFileSync("docs/dev/app-os-api.md", "utf8");
    const example = /```ts\n([\s\S]*?)```/.exec(guide)![1]!;
    const fake = installMatrix();
    const output: string[] = [];
    const view = {
      showUnsupported: vi.fn(), showOpening: vi.fn(), showClosed: vi.fn(), showRefused: vi.fn(),
      showTabs: vi.fn<(tabs: { name: string }[], select: (tab: unknown) => Promise<void>) => void>(),
      showTerminal: vi.fn<(actions: { send(text: string): void; close(): void }) => void>(),
      xterm: { write: (data: string) => output.push(data), reset() { output.length = 0; } },
    };
    const { outputText } = transpileModule(`async function run() {\n${example}\n}`, { compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.ESNext } });
    await (new Function("window", ...Object.keys(view), `${outputText}; return run();`) as (...values: unknown[]) => Promise<void>)(window, ...Object.values(view));
    await new Promise((done) => setTimeout(done, 20));
    expect(fake.opening).toBe(0);

    const [tabs, select] = view.showTabs.mock.calls[0]!;
    expect(tabs.map(({ name }) => name)).toEqual(["build", "server"]);
    await select(tabs[1]);
    await new Promise((done) => setTimeout(done, 20));
    const stream = fake.attachments()[0]!;
    expect([fake.opening, stream.input.ref, stream.sent]).toEqual([1, ref("b"), []]);
    stream.event(snapshot(0, "$ "));
    stream.event({ type: "output", seq: 1, data: "README.md" });
    expect([stream.open, output.join("")]).toEqual([true, "$ README.md"]);

    const actions = view.showTerminal.mock.calls[0]![0];
    actions.send("ls\r");
    expect(stream.sent).toEqual([{ type: "input", data: "ls\r" }]);
    actions.close();
    expect([stream.open, view.showClosed.mock.calls]).toEqual([false, [["closed"]]]);

    fake.attachError = "denied";
    await select(tabs[0]);
    expect(view.showRefused.mock.calls).toEqual([[expect.objectContaining({ code: "denied" })]]);
  });

  it("declares the smallest scopes, owner trust and a shipped icon, outside the default apps", () => {
    const manifest = JSON.parse(readFileSync(`${APP_DIR}/matrix.json`, "utf8")) as Record<string, unknown>;
    expect(manifest).toMatchObject({ permissions: ["terminal.list", "terminal.control"], listingTrust: "first_party", scope: "personal", runtime: "vite" });
    for (const permission of manifest.permissions as string[]) expect(AppOsScopeSchema.safeParse(permission).success).toBe(true);
    expect(existsSync(`home/system/icons/${String(manifest.icon)}.png`)).toBe(true);
    expect(existsSync("home/apps/terminal-lite")).toBe(false);
  });
});

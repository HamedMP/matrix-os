// @vitest-environment jsdom
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  APP_OS_CLOSE_REASONS, APP_OS_ERROR_CODES, APP_OS_OPERATIONS, APP_OS_STREAMS_PER_DOCUMENT, AppOsError, AppOsScopeSchema, MAX_APP_OS_SEND_BYTES,
  appOsFailure, appOsUtf8Bytes, createMatrixAppOs,
  type AppOsErrorCode, type AppOsOperationState, type AppOsSubscribeName, type AppOsTransport,
} from "@matrix-os/contracts/app-os";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React, { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../examples/apps/terminal-lite/src/App";
import { ATTACH_ERROR_COPY, ATTACH_STATE_COPY, CLOSE_COPY, ERROR_COPY, MISSING_API, NO_TABS, PASTE_TOO_LARGE } from "../../examples/apps/terminal-lite/src/copy";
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
    states: {} as Record<string, AppOsOperationState>,
    attachError: null as AppOsErrorCode | null,
    /** Runs while the owner reads the approval prompt. */
    beforeOpen: null as Promise<void> | null,
    ownership: "writer",
    nextSeq: 5,
    calls: [] as string[],
    open: () => streams.filter((stream) => stream.open),
    attachments: () => streams.filter((stream) => stream.operation === "terminal.tab.attach"),
  };
  const transport: AppOsTransport = {
    async describe() {
      return { version: 1, operations: Object.keys(APP_OS_OPERATIONS).map((name) => ({ name, state: fake.states[name] ?? "available" })) };
    },
    async call(operation, input) {
      fake.calls.push(operation);
      if (operation !== "terminal.tabs.list") throw new Error(`Unexpected call ${operation}`);
      APP_OS_OPERATIONS[operation].input.parse(input);
      if (fake.listError) return appOsFailure(fake.listError as "busy");
      return { ok: true, result: APP_OS_OPERATIONS[operation].output.parse(fake.list) };
    },
    async open(operation, input, handlers) {
      const definition = APP_OS_OPERATIONS[operation as AppOsSubscribeName];
      definition.input.parse(input);
      const attaching = operation === "terminal.tab.attach";
      if (attaching && fake.beforeOpen) await fake.beforeOpen;
      if (attaching && fake.attachError) throw new AppOsError(fake.attachError);
      if (fake.open().length >= APP_OS_STREAMS_PER_DOCUMENT) throw new AppOsError("busy");
      const stream: FakeStream = {
        operation: operation as AppOsSubscribeName, input: input as Record<string, unknown>, sent: [], open: true,
        event: (event) => { handlers.onEvent(definition.event.parse(event)); },
        end: (reason) => { stream.open = false; handlers.onClose(reason); },
      };
      streams.push(stream);
      if (attaching) queueMicrotask(() => {
        if (!stream.open) return;
        stream.event({ type: "attached", canonicalSize: { cols: 80, rows: 24 }, nextSeq: fake.nextSeq, ownership: fake.ownership });
      });
      return {
        send(frame) {
          if (!("send" in definition)) throw new Error("This stream takes no input");
          expect(appOsUtf8Bytes(JSON.stringify(frame))).toBeLessThanOrEqual(MAX_APP_OS_SEND_BYTES);
          stream.sent.push(definition.send.parse(frame));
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
    // A gateway may end the stream of a replaced app with `denied`; the next call has the reason.
    fake.listError = "conflict";
    await act(async () => { fake.open()[0]!.end("denied"); });
    await alertText("This app was updated. Reload it.");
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
    expect(write.mock.calls.map(([data]) => data)).toEqual(["\u001bc<img src=x onerror=alert(1)>", "<b data-injected>bold</b>"]);
    await waitFor(() => expect(emulators.at(-1)!.screen()).toContain("<img src=x onerror=alert(1)><b data-injected>"));
    expect(container.querySelector("img, b")).toBeNull();
    expect(JSON.stringify([...logs, vi.mocked(console.warn)].flatMap((log) => log.mock.calls))).not.toContain("onerror");
    for (const file of readdirSync(`${APP_DIR}/src`)) {
      expect(readFileSync(`${APP_DIR}/src/${file}`, "utf8"), file).not.toMatch(/innerHTML|insertAdjacentHTML|localStorage|\bfetch\(/);
    }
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
    expect(first.sent).toEqual([]);
    expect(fake.attachments()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Take over" }));
    await screen.findByText("You are typing in this terminal.");
    const second = fake.attachments()[1]!;
    expect(second.input).toMatchObject({ mode: "control", fromSeq: 10 });
    expect(first.open).toBe(false);
    await type("ok");
    expect([typed(first), typed(second)]).toEqual(["", "ok"]);
  });

  it.each([
    ["it attached as an observer", async (fake: Fake) => { fake.ownership = "observer"; return openTab(fake); }],
    ["the gateway refused its input", async (fake: Fake) => {
      const stream = await openTab(fake);
      await emit(stream, { type: "error", code: "conflict", message: "" });
      return stream;
    }],
  ])("shows that it is watching when %s", async (_name, open) => {
    const fake = installMatrix();
    render(<App />);
    const stream = await open(fake);
    expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
    await type("x");
    expect(typed(stream)).toBe("");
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

  it("asks for a new size when the pane changes, and draws the gateway's grid", async () => {
    const fake = installMatrix();
    render(<App />);
    const stream = await openTab(fake);
    act(() => { for (const resize of resizers) resize(); });
    await waitFor(() => expect(stream.sent).toContainEqual({ type: "resize", size: { cols: 80, rows: 24 }, mode: "soft" }));
    await emit(stream, { type: "canonical-size", canonicalSize: { cols: 100, rows: 30 } });
    expect(emulators.at(-1)).toMatchObject({ cols: 100, rows: 30 });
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

  it("closes a terminal whose approval arrives after the owner left it", async () => {
    const fake = installMatrix();
    let approve = () => {};
    fake.beforeOpen = new Promise((done) => { approve = done; });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /build/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    await act(async () => { approve(); });
    await waitFor(() => expect(fake.attachments()).toHaveLength(1));
    await waitFor(() => expect(fake.attachments()[0]!.open).toBe(false));
  });

  it("leaves no stream, observer, listener or emulator after it unmounts", async () => {
    const fake = installMatrix();
    const { unmount } = render(<StrictMode><App /></StrictMode>);
    fireEvent.click(await screen.findByRole("button", { name: /build/ }));
    await screen.findByText("You are typing in this terminal.");
    await waitFor(() => expect(fake.open()).toHaveLength(2));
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
      const parts = splitInput(text, 60);
      expect(parts.join("")).toBe(text);
      // Half of a surrogate pair would reach the terminal as a replacement character.
      for (const part of parts) expect(new TextDecoder().decode(new TextEncoder().encode(part))).toBe(part);
    }
  });

  it("declares the smallest scopes, owner trust and a shipped icon, outside the default apps", () => {
    const manifest = JSON.parse(readFileSync(`${APP_DIR}/matrix.json`, "utf8")) as Record<string, unknown>;
    expect(manifest).toMatchObject({ permissions: ["terminal.list", "terminal.control"], listingTrust: "first_party", scope: "personal", runtime: "vite" });
    for (const permission of manifest.permissions as string[]) expect(AppOsScopeSchema.safeParse(permission).success).toBe(true);
    expect(existsSync(`home/system/icons/${String(manifest.icon)}.png`)).toBe(true);
    expect(existsSync("home/apps/terminal-lite")).toBe(false);
  });
});

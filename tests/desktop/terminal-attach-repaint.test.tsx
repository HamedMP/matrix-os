// @vitest-environment jsdom
// A herdr-core attach repaints the whole terminal (screen and history). The
// view must show that paint once: reopening a terminal must not stack the
// core's history on top of a copy the window kept from the last visit.
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Terminal as XTerminal } from "@xterm/xterm";
import { corePaint } from "./fixtures/fake-herdr-core";
import { localTerminalPorts } from "./fixtures/local-terminal-ports";

const { terminals } = vi.hoisted(() => ({ terminals: [] as XTerminal[] }));
// The real xterm parser and buffer; only the instances are recorded.
vi.mock("@xterm/xterm", async (importActual) => {
  const actual = await importActual<typeof import("@xterm/xterm")>();
  return {
    ...actual,
    Terminal: class RecordedTerminal extends actual.Terminal {
      constructor(options?: ConstructorParameters<typeof actual.Terminal>[0]) {
        super(options);
        terminals.push(this);
      }
    },
  };
});
// jsdom has no WebGL.
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { dispose() {} } }));

import TerminalView from "@desktop/renderer/src/features/terminal/TerminalView";
import { createPaneAttachManager, resetAttachManager, setAlternateTerminalSockets } from "@desktop/renderer/src/features/terminal/terminal-runtime";
import { LOCAL_TERMINAL_SOCKETS } from "@desktop/renderer/src/features/terminal-window/local-terminal-socket";
import { useConnection } from "@desktop/renderer/src/stores/connection";

type Listener = (payload: unknown) => void;
let ports: ReturnType<typeof localTerminalPorts>;
function installOperator(options: { attachReply?: Promise<void> } = {}) {
  const listeners = new Map<string, Listener[]>();
  let nextAttach = 1;
  const invoke = vi.fn(async (channel: string) => {
    if (channel === "local-terminal:attach") {
      const attachId = nextAttach++;
      await options.attachReply;
      ports.streams.open(attachId);
      return { ok: true, attachId };
    }
    if (channel.startsWith("local-terminal:")) return { ok: true };
    if (channel === "state:get") return { value: null };
    throw new Error(`unexpected channel ${channel}`);
  });
  window.operator = {
    localTerminalStream: ports.bridge,
    invoke,
    on: (channel, callback) => {
      listeners.set(channel, [...(listeners.get(channel) ?? []), callback]);
      return () => listeners.set(channel, (listeners.get(channel) ?? []).filter((entry) => entry !== callback));
    },
  } as typeof window.operator;
  return {
    invoke,
    emit: (channel: string, payload: unknown) => { for (const listener of [...(listeners.get(channel) ?? [])]) listener(payload); },
    lastAttachId: () => nextAttach - 1,
  };
}

function bufferLines(terminal: XTerminal): string[] {
  const buffer = terminal.buffer.active;
  const lines: string[] = [];
  for (let row = 0; row < buffer.length; row += 1) lines.push(buffer.getLine(row)?.translateToString(true) ?? "");
  return lines;
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
// Port messages arrive as tasks; then xterm parses what it was given.
const drawn = (terminal: XTerminal) => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 10));
  await new Promise<void>((resolve) => terminal.write("", resolve));
});

describe("herdr-core attach repaint", () => {
  beforeEach(() => {
    terminals.length = 0;
    ports = localTerminalPorts();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    useConnection.setState({ status: "signed-out", platformHost: "https://app.matrix-os.com", runtimeSlot: "primary", api: null } as never);
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
    setAlternateTerminalSockets(LOCAL_TERMINAL_SOCKETS);
  });
  afterEach(() => {
    cleanup();
    ports.dispose();
    setAlternateTerminalSockets(null);
    resetAttachManager();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows the core's history once when a terminal is reopened", async () => {
    const operator = installOperator();
    const history = Array.from({ length: 40 }, (_, index) => `history line ${index}`);
    const paint = (rows: number) => corePaint({ history, screen: ["$ ls", "README.md", "$ "], rows });

    const first = render(<TerminalView sessionName="local:t1" active />);
    await flush();
    const firstTerminal = terminals.at(-1)!;
    ports.output(operator.lastAttachId(), paint(firstTerminal.rows));
    await drawn(firstTerminal);
    expect(bufferLines(firstTerminal).filter((line) => line === "history line 7")).toHaveLength(1);
    first.unmount();

    // Reopened: the core paints the same terminal again.
    render(<TerminalView sessionName="local:t1" active />);
    await flush();
    const reopened = terminals.at(-1)!;
    expect(reopened).not.toBe(firstTerminal);
    // Nothing of the last visit is drawn under the core's paint.
    await drawn(reopened);
    expect(bufferLines(reopened).some((line) => line.startsWith("history line"))).toBe(false);
    ports.output(operator.lastAttachId(), paint(reopened.rows));
    await drawn(reopened);

    const lines = bufferLines(reopened);
    expect(lines.filter((line) => line === "history line 7")).toHaveLength(1);
    expect(lines.filter((line) => line === "README.md")).toHaveLength(1);
  });

  // P0 (Studio v2 signed-out, dev build): Studio's panes use their own pane attach
  // manager, which ignored herdr-core's repaint on attach, so a fresh local shell's
  // prompt never showed and a reopened pane drew the old screen under the new paint.
  it("a pane attach manager shows a local terminal's prompt, and its history once when reopened", async () => {
    const operator = installOperator();
    const history = Array.from({ length: 30 }, (_, index) => `pane history ${index}`);
    const paint = (rows: number) => corePaint({ history, screen: ["user@host:~$ "], rows });

    const first = render(<TerminalView sessionName="local:t7" active attachManager={createPaneAttachManager()} />);
    await flush();
    const firstTerminal = terminals.at(-1)!;
    ports.output(operator.lastAttachId(), paint(firstTerminal.rows));
    await drawn(firstTerminal);
    expect(bufferLines(firstTerminal).map((line) => line.trim())).toContain("user@host:~$");
    first.unmount();

    render(<TerminalView sessionName="local:t7" active attachManager={createPaneAttachManager()} />);
    await flush();
    const reopened = terminals.at(-1)!;
    await drawn(reopened);
    expect(bufferLines(reopened).some((line) => line.startsWith("pane history"))).toBe(false);
    ports.output(operator.lastAttachId(), paint(reopened.rows));
    await drawn(reopened);
    const lines = bufferLines(reopened);
    expect(lines.filter((line) => line === "pane history 5")).toHaveLength(1);
    expect(lines.filter((line) => line.trim() === "user@host:~$")).toHaveLength(1);
  });

  // Two consumers (Studio's terminals and the Terminal window) register local sockets;
  // one unmounting must not unregister them while the other still uses them.
  it("keeps local sockets registered until the last consumer unregisters", async () => {
    setAlternateTerminalSockets(LOCAL_TERMINAL_SOCKETS); // a second consumer (beforeEach registered the first)
    setAlternateTerminalSockets(null); // the second unmounts
    const operator = installOperator();
    render(<TerminalView sessionName="local:t8" active />);
    await flush();
    const terminal = terminals.at(-1)!;
    ports.output(operator.lastAttachId(), corePaint({ history: [], screen: ["still-local$ "], rows: terminal.rows }));
    await drawn(terminal);
    expect(bufferLines(terminal).map((line) => line.trim())).toContain("still-local$");
  });

  it("keeps a first paint that reached the window before the attach reply", async () => {
    let reply!: () => void;
    const operator = installOperator({ attachReply: new Promise<void>((resolve) => { reply = resolve; }) });
    render(<TerminalView sessionName="local:t2" active />);
    await flush();
    const terminal = terminals.at(-1)!;
    // The core's paint can share a read with its answer to the attach.
    ports.output(1, corePaint({ history: ["early history"], screen: ["$ "], rows: terminal.rows }));
    await act(async () => { reply(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    await drawn(terminal);
    expect(bufferLines(terminal).filter((line) => line === "early history")).toHaveLength(1);
  });

  it("tells the core this terminal's colours and cell size, and when it gains or loses focus", async () => {
    installOperator();
    render(<TerminalView sessionName="local:t5" active />);
    await flush();
    await vi.waitFor(() => expect(ports.host.facts).toHaveBeenCalled());
    const [, facts] = ports.host.facts.mock.calls.at(-1)!;
    // The default dark theme, as #rrggbb.
    expect(facts.bg).toMatch(/^#[0-9a-f]{6}$/);
    expect(facts.fg).toMatch(/^#[0-9a-f]{6}$/);
    const terminal = terminals.at(-1)!;
    act(() => { terminal.textarea!.dispatchEvent(new FocusEvent("blur")); });
    act(() => { terminal.textarea!.dispatchEvent(new FocusEvent("focus")); });
    await vi.waitFor(() => expect(ports.host.focus.mock.calls.map(([, focused]) => focused).slice(-2)).toEqual([false, true]));
  });
});

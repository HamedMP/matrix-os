// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// How many times each terminal's view was mounted, to catch a pane that remounts (and loses its screen).
const mounts = vi.hoisted(() => new Map<string, number>());

vi.mock("@desktop/renderer/src/features/terminal/TerminalView", () => ({
  default: ({ sessionName, focused, onPaneAction }: { sessionName: string; focused?: boolean; onPaneAction?: (action: unknown) => void }) => {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- a test double counting its own mounts
    React.useEffect(() => { mounts.set(sessionName, (mounts.get(sessionName) ?? 0) + 1); }, [sessionName]);
    return (
      <div data-testid="terminal-view">
        {sessionName}
        {focused ? ["split", "resize", "close"].map((type) => (
          <button key={type} type="button" aria-label={`Terminal ${type}`} onClick={() => onPaneAction?.({ type, direction: "right" })} />
        )) : null}
      </div>
    );
  },
}));

import TerminalWindowApp from "@desktop/renderer/src/features/terminal-window/TerminalWindowApp";
import { spacesInOrder } from "@desktop/renderer/src/features/terminal-window/TerminalWindowSidebar";
import { HerdrLayoutSchema, type HerdrLayout, type HerdrNode, type HerdrSpace, type HerdrTab } from "@desktop/shared/herdr-layouts";

// Spec 2720, Behaviour: an ssh machine's terminals in the spaces, tabs and panes Herdr keeps there. Reading only.

const id = (prefix: "sp" | "t" | "p" | "s", n: number) => `${prefix}${n.toString(16).padStart(32, "0")}`;
const pane = (n: number, machine = "vps"): HerdrNode => ({ type: "pane", id: id("p", n), terminal: `${machine}/t${n}`, weight: 1 });
const box = (type: "row" | "column", boxId: string, children: HerdrNode[]): HerdrNode => ({ type, id: boxId, weight: 1, children });
const terminalsOf = (node: HerdrNode): string[] => (node.type === "pane" ? [node.terminal] : node.children.flatMap(terminalsOf));
const tab = (n: number, children: HerdrNode[], name = ""): HerdrTab => {
  const root = box("row", id("t", n), children);
  return { id: id("t", n), name, readOnly: false, root, terminals: terminalsOf(root) };
};
const space = (n: number, name: string, tabs: HerdrTab[]): HerdrSpace => ({ id: id("sp", n), name, tabs });
const layout = (spaces: HerdrSpace[], extra: Partial<HerdrLayout> = {}): HerdrLayout =>
  HerdrLayoutSchema.parse({ machine: "vps", state: "ready", version: 1, spaces, ...extra });
/** t1 | (t2 over t3) | t4 */
const FOUR = [pane(1), box("column", id("s", 1), [pane(2), pane(3)]), pane(4)];

type Fact = { id: string; title: string; status: null; statusAt: null; turn: number; seenTurn: null; finished: boolean };
const fact = (terminal: string, title = `shell ${terminal.replace("vps/", "")}`): Fact =>
  ({ id: terminal, title, status: null, statusAt: null, turn: 0, seenTurn: null, finished: false });
const facts = (...numbers: number[]) => numbers.map((n) => fact(`vps/t${n}`));
const machine = (name = "vps", state = "connected") => ({ name, target: `me@${name}`, state, temporary: false });

const PANES_KEY = "matrix.terminal-window.panes.v1";
/** What this window saved for the machine before Herdr had a layout there: t1 over t2. */
const SAVED = JSON.stringify({ "ssh:vps": [{
  id: "saved1", focus: "a", zoom: null,
  root: { type: "split", id: "s", axis: "column", ratio: 0.5, first: { type: "leaf", id: "a", terminal: "ssh:vps|vps/t1" }, second: { type: "leaf", id: "b", terminal: "ssh:vps|vps/t2" } },
}] });

function installOperator(options: { facts?: Fact[]; layouts?: HerdrLayout[]; machines?: unknown[]; answer?: () => Promise<unknown>; watch?: () => unknown; hold?: () => Promise<void> } = {}) {
  const listeners = new Map<string, Array<(payload: unknown) => void>>();
  const world = { facts: options.facts ?? facts(1, 2, 3, 4), machines: options.machines ?? [machine()], layouts: options.layouts ?? [] };
  let next = 10;
  const emit = (channel: string, payload: unknown) => { for (const listener of listeners.get(channel) ?? []) listener(payload); };
  const invoke = vi.fn(async (channel: string, payload?: unknown): Promise<unknown> => {
    switch (channel) {
      case "auth:status": return { signedIn: false, platformHost: "https://app.matrix-os.com", authGeneration: 0 };
      case "state:get": return { value: null };
      case "app:get-zoom": return { factor: 1 };
      case "local-terminal:watch": return options.watch?.() ?? { status: "ready", terminals: world.facts };
      case "local-terminal:machines": return { status: "ready", machines: world.machines };
      case "local-terminal:layouts": return options.answer?.() ?? { status: "ready", layouts: world.layouts };
      case "local-terminal:create": {
        await options.hold?.();
        const on = (payload as { machine?: string }).machine;
        const created = `${on ? `${on}/` : ""}t${next++}`;
        world.facts = [...world.facts, fact(created)];
        queueMicrotask(() => emit("local-terminal:facts", { terminals: world.facts }));
        return { status: "ready", id: created };
      }
      case "local-terminal:remove":
        world.facts = world.facts.filter((entry) => entry.id !== (payload as { id: string }).id);
        queueMicrotask(() => emit("local-terminal:facts", { terminals: world.facts }));
        return { ok: true };
      default: return { ok: true };
    }
  });
  window.operator = {
    invoke,
    on: (channel, callback) => {
      listeners.set(channel, [...(listeners.get(channel) ?? []), callback]);
      return () => listeners.set(channel, (listeners.get(channel) ?? []).filter((entry) => entry !== callback));
    },
  };
  return {
    invoke, world,
    created: () => invoke.mock.calls.filter(([channel]) => channel === "local-terminal:create").map(([, payload]) => payload),
    command: (command: Record<string, unknown>) => act(() => emit("terminal-window:command", command)),
    facts: (terminals: Fact[]) => { world.facts = terminals; act(() => emit("local-terminal:facts", { terminals })); },
    /** A changed layout, as main keeps it (for the next answer) and announces it. */
    layout: (changed: HerdrLayout) => {
      world.layouts = [...world.layouts.filter((known) => known.machine !== changed.machine), changed];
      act(() => emit("local-terminal:layouts-changed", { layout: changed }));
    },
    focusWindow: () => act(async () => emit("window:focus-changed", { focused: true })),
  };
}

const panes = () => screen.queryAllByRole("region").filter((element) => element.hasAttribute("data-pane"));
const paneNames = () => panes().map((each) => each.getAttribute("aria-label"));
const focusedPane = () => panes().find((each) => each.hasAttribute("data-focused"))?.getAttribute("aria-label");
const zoomedPanes = () => panes().filter((each) => each.hasAttribute("data-zoomed")).map((each) => each.getAttribute("aria-label"));
const tabNames = () => within(screen.getByRole("tablist", { name: "Open terminals" })).queryAllByRole("tab").map((each) => each.textContent);
const sidebar = () => screen.getByRole("navigation", { name: "Terminals" });
const listed = () => within(sidebar()).queryAllByRole("group", { name: / actions$/ }).length;
const placeOf = (name: string) => {
  const { left, top, width, height } = panes().find((each) => each.getAttribute("aria-label") === name)!.style;
  return [left, top, width, height].map((value) => Math.round(Number(/([\d.]+)%/.exec(value)?.[1] ?? 0)));
};

async function open(name: string) {
  render(<TerminalWindowApp />);
  await choose(name);
}
async function choose(name: string) {
  await screen.findByRole("navigation", { name: "Terminals" });
  fireEvent.click(await within(sidebar()).findByRole("button", { name: new RegExp(`${name}(?!\\d)`) }));
}

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.open = false; });
});
beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); window.localStorage.clear(); mounts.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("Herdr tabs", () => {
  it("open as a whole, focused on the chosen terminal, as one tab", async () => {
    installOperator({ layouts: [layout([space(1, "work", [tab(1, FOUR)])])] });
    await open("shell t3");
    await waitFor(() => expect(paneNames()).toEqual(["shell t1", "shell t2", "shell t3", "shell t4"]));
    expect(focusedPane()).toBe("shell t3");
    expect(tabNames()).toEqual(["shell t34"]);
    expect(["shell t1", "shell t2", "shell t3", "shell t4"].map(placeOf)).toEqual([[0, 0, 33, 100], [33, 0, 33, 50], [33, 50, 33, 50], [67, 0, 33, 100]]);
  });

  it("show their own name in the tab bar, else the focused terminal's", async () => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)], "deploy"), tab(2, [pane(3), pane(4)])])])] });
    await open("shell t1");
    await waitFor(() => expect(tabNames()).toEqual(["deploy2"]));
    await choose("shell t3");
    await waitFor(() => expect(tabNames()).toEqual(["deploy2", "shell t32"]));
    operator.command({ command: "focus-pane", direction: "right" });
    expect(tabNames()).toEqual(["deploy2", "shell t42"]);
    // A tab off screen keeps its focused pane, and comes back to it.
    fireEvent.click(screen.getByRole("tab", { name: /deploy/ }));
    expect(tabNames()).toEqual(["deploy2", "shell t42"]);
    fireEvent.click(screen.getByRole("tab", { name: /shell t4/ }));
    expect(focusedPane()).toBe("shell t4");
  });

  it("open to the terminal they were opened with after the window was closed", async () => {
    window.localStorage.setItem("matrix.terminal-window.tabs.v1", JSON.stringify(["ssh:vps|vps/t3"]));
    installOperator({ layouts: [layout([space(1, "work", [tab(1, FOUR)])])] });
    render(<TerminalWindowApp />);
    await waitFor(() => expect(tabNames()).toEqual(["shell t34"]));
  });

  it("leave a terminal that is in none of them alone", async () => {
    installOperator({ layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)])])])] });
    await open("shell t4");
    await waitFor(() => expect(paneNames()).toEqual(["shell t4"]));
  });

  it("list a read-only tab's terminals singly in its space, and show each alone", async () => {
    installOperator({ layouts: [layout([space(1, "work", [{ id: id("t", 1), name: "odd", readOnly: true, root: null, terminals: ["vps/t1", "vps/t2"] }])])] });
    await open("shell t1");
    await waitFor(() => expect(paneNames()).toEqual(["shell t1"]));
    fireEvent.click(screen.getByRole("button", { name: "Show vps projects" }));
    fireEvent.click(await screen.findByTitle("work"));
    await waitFor(() => expect(listed()).toBe(2));
  });
});

describe("Herdr spaces", () => {
  it("are listed under their machine, and Ctrl+1…9 reaches them", async () => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)])]), space(2, "", [tab(2, [pane(3)])])])] });
    await open("shell t4");
    fireEvent.click(await screen.findByRole("button", { name: "Show vps projects" }));
    const spaces = () => within(screen.getByRole("list", { name: "vps spaces" })).getAllByRole("listitem").map((item) => item.getAttribute("data-space"));
    expect(spaces()).toEqual(["ssh:vps|work", "ssh:vps|Space 2"]);
    // This computer, vps, work, Space 2.
    operator.command({ command: "space", index: 3 });
    expect(listed()).toBe(2);
    expect(screen.getByRole("status", { name: "Space work on vps" })).toBeTruthy();
    operator.command({ command: "space", index: 4 });
    expect(listed()).toBe(1);
  });

  // Controller ruling: Herdr's order, not the number of terminals, unless the person dragged them.
  it.each([
    ["Herdr's order", undefined, ["small", "big", "Space 3"]],
    ["the person's own order", ["Space 3", "big", "small"], ["Space 3", "big", "small"]],
    ["the person's own order, then Herdr's for the rest", ["Space 3"], ["Space 3", "small", "big"]],
  ])("are in %s, also for Ctrl+1…9", async (_name, dragged, expected) => {
    if (dragged) window.localStorage.setItem("matrix.terminal-window.sidebar.v1", JSON.stringify({ spaceOrder: { "ssh:vps": dragged } }));
    const operator = installOperator({
      layouts: [layout([space(1, "small", [tab(1, [pane(1)])]), space(2, "big", [tab(2, [pane(2), pane(3)])]), space(3, "", [tab(3, [pane(4)])])])],
    });
    await open("shell t1");
    fireEvent.click(await screen.findByRole("button", { name: "Show vps projects" }));
    expect(within(screen.getByRole("list", { name: "vps spaces" })).getAllByRole("listitem").map((item) => item.getAttribute("data-space")))
      .toEqual(expected.map((name) => `ssh:vps|${name}`));
    for (const [index, name] of expected.entries()) {
      operator.command({ command: "space", index: index + 3 });
      expect(screen.getByRole("status", { name: `Space ${name} on vps` })).toBeTruthy();
    }
  });

  it("leave the order of a machine without a Herdr layout by terminal count", () => {
    const row = (key: string, machineId: string, name: string) => ({ key, name: key, machine: { id: machineId, name: machineId, remote: true }, space: name });
    const rows = [row("1", "computer:a", "small"), row("2", "computer:a", "big"), row("3", "computer:a", "big"), row("4", "ssh:vps", "small"), row("5", "ssh:vps", "big"), row("6", "ssh:vps", "big")];
    expect(spacesInOrder(["computer:a", "ssh:vps"], rows, {}, { "ssh:vps": ["small", "big"] }).map((each) => each.space))
      .toEqual([undefined, "big", "small", undefined, "small", "big"]);
  });

  it.each([
    ["Cmd+T", (operator: ReturnType<typeof installOperator>) => operator.command({ command: "new-terminal" })],
    ["the tab bar's +", () => { fireEvent.click(screen.getByRole("button", { name: "New terminal tab" })); }],
    ["the machine's +", () => { fireEvent.click(screen.getByRole("button", { name: "New terminal on vps" })); }],
  ])("give way to their machine when %s starts a terminal there", async (_name, start) => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)])])])] });
    await open("shell t1");
    await waitFor(() => expect(paneNames()).toHaveLength(2));
    operator.command({ command: "space", index: 3 });
    expect(listed()).toBe(2);
    start(operator);
    await waitFor(() => expect(paneNames()).toEqual(["shell t10"]));
    expect(operator.created()).toEqual([{ cols: 100, rows: 30, machine: "vps" }]);
    expect(screen.getByRole("status", { name: "Space vps" })).toBeTruthy();
    await waitFor(() => expect(tabNames()).toContain("shell t10"));
  });

  it("stay active when the person chose something else while the terminal started", async () => {
    let release: () => void = () => undefined;
    const operator = installOperator({
      layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)])])])], hold: () => new Promise((resolve) => { release = resolve; }),
    });
    await open("shell t1");
    await waitFor(() => expect(paneNames()).toHaveLength(2));
    operator.command({ command: "space", index: 3 });
    operator.command({ command: "new-terminal" });
    await waitFor(() => expect(operator.created()).toHaveLength(1));
    operator.command({ command: "focus-pane", direction: "right" });
    await act(async () => { release(); });
    expect(focusedPane()).toBe("shell t2");
    expect(screen.getByRole("status", { name: "Space work on vps" })).toBeTruthy();
  });
});

describe("a machine's Herdr layout", () => {
  it.each([
    ["none", layout([], { state: "none" })],
    ["unsupported", layout([], { state: "unsupported" })],
    ["never read", layout([], { state: "offline", version: 0 })],
    ["out of reach without a layout before", layout([], { state: "offline", version: 4 })],
  ])("is not used when it is %s: the window's saved panes are", async (_name, stored) => {
    window.localStorage.setItem(PANES_KEY, SAVED);
    const operator = installOperator({ layouts: [stored] });
    await open("shell t1");
    await waitFor(() => expect(paneNames()).toEqual(["shell t1", "shell t2"]));
    operator.command({ command: "split-right" });
    await waitFor(() => expect(paneNames()).toEqual(["shell t1", "shell t10", "shell t2"]));
    expect(JSON.parse(window.localStorage.getItem(PANES_KEY)!)["ssh:vps"][0].root.first.type).toBe("split");
  });

  it.each(["ready", "offline"] as const)("replaces the saved panes when it is %s, and leaves them stored", async (state) => {
    window.localStorage.setItem(PANES_KEY, SAVED);
    const operator = installOperator({ facts: [...facts(1, 2, 3, 4), fact("t1", "here")], layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(4)])])], { state })] });
    await open("shell t1");
    await waitFor(() => expect(paneNames()).toEqual(["shell t1", "shell t4"]));
    operator.command({ command: "zoom-pane" });
    operator.command({ command: "focus-pane", direction: "right" });
    // Not in a Herdr tab: alone, whatever was saved.
    await choose("shell t2");
    await waitFor(() => expect(paneNames()).toEqual(["shell t2"]));
    expect(window.localStorage.getItem(PANES_KEY)).toBe(SAVED);
    // Saving another machine's panes keeps this one's entry.
    await choose("here");
    operator.command({ command: "split-right" });
    await waitFor(() => expect(paneNames()).toEqual(["here", "shell t10"]));
    const stored = JSON.parse(window.localStorage.getItem(PANES_KEY)!);
    expect(Object.keys(stored).sort()).toEqual(["local", "ssh:vps"]);
    expect(stored["ssh:vps"]).toEqual(JSON.parse(SAVED)["ssh:vps"]);
  });

  it("that arrives while a split's terminal starts keeps that split out of the saved panes", async () => {
    let release: () => void = () => undefined;
    const operator = installOperator({ hold: () => new Promise((resolve) => { release = resolve; }) });
    await open("shell t1");
    operator.command({ command: "split-right" });
    await waitFor(() => expect(operator.created()).toHaveLength(1));
    operator.layout(layout([space(1, "work", [tab(1, [pane(1), pane(2)])])]));
    await act(async () => { release(); });
    // The terminal runs and is shown on its own.
    await waitFor(() => expect(paneNames()).toEqual(["shell t10"]));
    expect(window.localStorage.getItem(PANES_KEY)).toBeNull();
  });

  it("says so under the machine when only Herdr can read it", async () => {
    const operator = installOperator({ layouts: [layout([], { state: "unsupported" })] });
    await open("shell t1");
    const vps = () => within(screen.getByRole("list", { name: "Machines" }));
    expect(await vps().findByText("Layout is managed in Herdr")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show vps projects" })).toBeNull();
    for (const state of ["none", "ready", "offline"] as const) {
      operator.layout(layout([], { state, version: 2 }));
      expect(vps().queryByText("Layout is managed in Herdr")).toBeNull();
    }
  });

  it("is the pushed one when that comes before or after the answer", async () => {
    let answer: (result: unknown) => void = () => undefined;
    const old = layout([space(1, "old", [tab(1, [pane(1), pane(2)])])]);
    const operator = installOperator({ answer: () => new Promise((resolve) => { answer = resolve; }) });
    await open("shell t1");
    await waitFor(() => expect(operator.invoke).toHaveBeenCalledWith("local-terminal:layouts", {}));
    operator.layout(layout([space(1, "new", [tab(1, [pane(1), pane(3)])])], { version: 2 }));
    expect(paneNames()).toEqual(["shell t1", "shell t3"]);
    await act(async () => { answer({ status: "ready", layouts: [old, layout([space(1, "box", [tab(1, [pane(1, "box")])])], { machine: "box" })] }); });
    expect(paneNames()).toEqual(["shell t1", "shell t3"]);
    operator.layout(layout([space(1, "newer", [tab(1, [pane(1), pane(4)])])], { version: 3 }));
    expect(paneNames()).toEqual(["shell t1", "shell t4"]);
  });

  it("is asked for again when the local terminals come back", async () => {
    let up = false;
    const operator = installOperator({
      watch: () => (up ? { status: "ready", terminals: facts(1, 2) } : { status: "unavailable" }),
      answer: async () => (up ? { status: "ready", layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)])])])] } : { status: "unavailable" }),
    });
    render(<TerminalWindowApp />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    up = true;
    fireEvent.click(retry);
    await choose("shell t1");
    await waitFor(() => expect(paneNames()).toEqual(["shell t1", "shell t2"]));
    expect(operator.invoke.mock.calls.filter(([channel]) => channel === "local-terminal:layouts").length).toBeLessThanOrEqual(2);
  });

  it("is asked for again after a failed answer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let up = false;
    installOperator({ answer: async () => (up ? { status: "ready", layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)])])])] } : { status: "unavailable" }) });
    await open("shell t1");
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(paneNames()).toEqual(["shell t1"]);
    up = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(paneNames()).toEqual(["shell t1", "shell t2"]);
  });

  it("goes with its machine, and one that comes before its machine is listed stays", async () => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)])])])] });
    await open("shell t1");
    await waitFor(() => expect(paneNames()).toHaveLength(2));
    operator.world.machines = [];
    await operator.focusWindow();
    await waitFor(() => expect(paneNames()).toEqual(["shell t1"]));
    // The name is given to another machine: the old layout does not come back.
    operator.layout(layout([space(1, "work", [tab(1, [pane(1), pane(3)])])]));
    operator.world.machines = [machine()];
    await operator.focusWindow();
    await waitFor(() => expect(paneNames()).toEqual(["shell t1", "shell t3"]));
  });
});

describe("a machine that comes back to the list", () => {
  // Fault detected (review of task 5): main saw no change, so it announced nothing and the panes stayed away.
  it("has its layout again, though nothing is announced", async () => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)])])])] });
    await open("shell t1");
    await waitFor(() => expect(paneNames()).toHaveLength(2));
    operator.world.machines = [];
    await operator.focusWindow();
    await waitFor(() => expect(paneNames()).toEqual(["shell t1"]));
    operator.world.machines = [machine()];
    await operator.focusWindow();
    await waitFor(() => expect(paneNames()).toEqual(["shell t1", "shell t2"]));
  });
});

describe("a change made in Herdr", () => {
  it("moves panes without mounting a kept terminal again", async () => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, FOUR)])])] });
    await open("shell t2");
    await waitFor(() => expect([1, 2, 3, 4].map((n) => mounts.get(`local:vps/t${n}`))).toEqual([1, 1, 1, 1]));
    operator.layout(layout([space(1, "work", [tab(1, [pane(4), box("column", id("s", 2), [pane(2), pane(1)])])])], { version: 2 }));
    expect(paneNames()).toEqual(["shell t4", "shell t2", "shell t1"]);
    expect(focusedPane()).toBe("shell t2");
    expect(placeOf("shell t1")).toEqual([50, 50, 50, 50]);
    await act(async () => {});
    expect([1, 2, 3, 4].map((n) => mounts.get(`local:vps/t${n}`))).toEqual([1, 1, 1, 1]);
  });

  it("selects the neighbour when the focused pane leaves, even if its terminal keeps running", async () => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, FOUR)])])] });
    await open("shell t3");
    await waitFor(() => expect(paneNames()).toHaveLength(4));
    await waitFor(() => expect(mounts.size).toBe(4));
    operator.layout(layout([space(1, "work", [tab(1, [pane(1), pane(2), pane(4)])])], { version: 2 }));
    expect(paneNames()).toEqual(["shell t1", "shell t2", "shell t4"]);
    expect(focusedPane()).toBe("shell t2");
    expect([...mounts.values()]).toEqual([1, 1, 1, 1]);
    // Chosen on purpose, the terminal that left shows alone.
    await choose("shell t3");
    expect(paneNames()).toEqual(["shell t3"]);
  });

  it("does not move a person who comes back to a terminal that left its tab meanwhile", async () => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)])])])] });
    await open("shell t1");
    await waitFor(() => expect(paneNames()).toHaveLength(2));
    await choose("shell t4");
    operator.layout(layout([space(1, "work", [tab(1, [pane(2)])])], { version: 2 }));
    await choose("shell t1");
    expect(paneNames()).toEqual(["shell t1"]);
    expect(focusedPane()).toBe("shell t1");
  });

  it("follows the focused terminal into another tab", async () => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)]), tab(2, [pane(3)])])])] });
    await open("shell t1");
    await waitFor(() => expect(paneNames()).toHaveLength(2));
    operator.layout(layout([space(1, "work", [tab(1, [pane(2)]), tab(2, [pane(3), pane(1)])])], { version: 2 }));
    expect(paneNames()).toEqual(["shell t3", "shell t1"]);
    expect(focusedPane()).toBe("shell t1");
  });

  it("selects a neighbour when the focused terminal ends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)])])])] });
    await open("shell t2");
    await waitFor(() => expect(paneNames()).toHaveLength(2));
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    operator.facts(facts(1, 3, 4));
    expect(paneNames()).toEqual(["shell t1"]);
    expect(focusedPane()).toBe("shell t1");
  });
});

describe("a pane whose terminal is not listed yet", () => {
  it("is kept for 5 s, then left out until its terminal is listed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)])])])] });
    await open("shell t1");
    await waitFor(() => expect(paneNames()).toHaveLength(2));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    operator.layout(layout([space(1, "work", [tab(1, [pane(1), pane(2), pane(9)])])], { version: 2 }));
    expect(paneNames()).toEqual(["shell t1", "shell t2", "Terminal"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(paneNames()).toHaveLength(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    expect(paneNames()).toEqual(["shell t1", "shell t2"]);
    operator.facts(facts(1, 2, 9));
    expect(paneNames()).toEqual(["shell t1", "shell t2", "shell t9"]);
  });

  it("is kept while its machine is not connected", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    installOperator({
      facts: facts(1), machines: [machine("vps", "unreachable")], layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)])])], { state: "offline" })],
    });
    await open("shell t1");
    await waitFor(() => expect(paneNames()).toHaveLength(2));
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(paneNames()).toHaveLength(2);
  });
});

describe("a machine that goes out of reach", () => {
  // Fault detected (review of task 5): the polled ssh list still said connected, so every unlisted pane was dropped.
  it("keeps its tab in the tab bar, with every pane, while the ssh list still says connected", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const spaces = [space(1, "work", [tab(1, FOUR)])];
    const operator = installOperator({ layouts: [layout(spaces)] });
    await open("shell t2");
    await waitFor(() => expect(mounts.size).toBe(4));
    expect(tabNames()).toEqual(["shell t24"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    operator.layout(layout(spaces, { state: "offline" }));
    operator.facts([]);
    await act(async () => {});
    const shown = () => panes().map((each) => each.getAttribute("data-terminal"));
    expect(shown()).toEqual([1, 2, 3, 4].map((n) => `ssh:vps|vps/t${n}`));
    // Its terminals are not listed now, so the tab has no terminal's name to show.
    expect(tabNames()).toEqual(["Terminal4"]);
    operator.facts(facts(1, 2, 3, 4));
    operator.layout(layout(spaces));
    expect(focusedPane()).toBe("shell t2");
    expect(tabNames()).toEqual(["shell t24"]);
    expect([...mounts.values()]).toEqual([1, 1, 1, 1]);
    // Back in reach, a terminal that is missing is gone.
    operator.facts(facts(1, 2, 4));
    expect(paneNames()).toEqual(["shell t1", "shell t2", "shell t4"]);
    expect(tabNames()).toEqual(["shell t23"]);
    operator.facts([]);
    expect(tabNames()).toEqual([]);
  });

  // Fault detected (re-review of task 5): the filter only knew listed terminals, so the offline machine's tabs were hidden.
  it.each([
    ["the machine", 2, ["alpha2", "beta", "gamma"]],
    ["one Herdr space", 3, ["alpha2", "beta"]],
  ])("keeps its tabs with %s chosen, and Ctrl+Tab and Cmd+1…9 reach them", async (_name, index, expected) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const spaces = [space(1, "work", [tab(1, [pane(1), pane(2)], "alpha"), tab(2, [pane(3)], "beta")]), space(2, "play", [tab(3, [pane(4)], "gamma")])];
    const operator = installOperator({ facts: [...facts(1, 2, 3, 4), fact("t1", "here")], layouts: [layout(spaces)] });
    await open("here");
    for (const name of ["shell t1", "shell t3", "shell t4", "shell t1"]) await choose(name);
    await waitFor(() => expect(tabNames()).toEqual(["here", "alpha2", "beta", "gamma"]));
    operator.command({ command: "space", index });
    expect(tabNames()).toEqual(expected);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_100); });
    operator.layout(layout(spaces, { state: "offline" }));
    operator.facts([fact("t1", "here")]);
    expect(tabNames()).toEqual(expected);
    expect(panes()).toHaveLength(2);
    const onScreen = () => panes().map((each) => each.getAttribute("data-terminal"));
    operator.command({ command: "next-tab" });
    expect(onScreen()).toEqual(["ssh:vps|vps/t3"]);
    operator.command({ command: "select", index: 1 });
    expect(onScreen()).toEqual(["ssh:vps|vps/t1", "ssh:vps|vps/t2"]);
    expect(tabNames()).toEqual(expected);
  });

  it("keeps its tabs with the machine chosen when the ssh list says so before its layout does", async () => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)], "alpha")])])] });
    await open("shell t1");
    await waitFor(() => expect(tabNames()).toEqual(["alpha2"]));
    operator.command({ command: "space", index: 2 });
    operator.world.machines = [machine("vps", "unreachable")];
    await operator.focusWindow();
    operator.facts([]);
    expect(tabNames()).toEqual(["alpha2"]);
  });

  it("without a Herdr layout there still has its tabs hidden by a filter while its terminals are not listed", async () => {
    window.localStorage.setItem(PANES_KEY, SAVED);
    const operator = installOperator({ machines: [machine("vps", "unreachable")], layouts: [layout([], { state: "offline" })] });
    await open("shell t1");
    await waitFor(() => expect(tabNames()).toEqual(["shell t12"]));
    operator.command({ command: "space", index: 2 });
    expect(tabNames()).toEqual(["shell t12"]);
    operator.facts([]);
    expect(tabNames()).toEqual([]);
    operator.command({ command: "space", index: 0 });
    expect(tabNames()).toEqual(["Terminal2"]);
  });

  it("without a Herdr layout there loses missing terminals as before", async () => {
    window.localStorage.setItem(PANES_KEY, SAVED);
    const operator = installOperator({ layouts: [layout([], { state: "none" })] });
    await open("shell t1");
    await waitFor(() => expect(tabNames()).toEqual(["shell t12"]));
    operator.layout(layout([], { state: "offline" }));
    operator.facts(facts(1));
    expect(paneNames()).toEqual(["shell t1"]);
    expect(tabNames()).toEqual(["shell t1"]);
    operator.facts([]);
    expect(tabNames()).toEqual([]);
  });
});

describe("on a Herdr tab, for now", () => {
  it("focus and zoom work, and each tab keeps its own zoom", async () => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, [pane(1), pane(2)]), tab(2, [pane(3), pane(4)])])])] });
    await open("shell t1");
    await waitFor(() => expect(paneNames()).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Zoom pane shell t2" }));
    expect(zoomedPanes()).toEqual(["shell t2"]);
    expect(focusedPane()).toBe("shell t2");
    // Zoom follows focus, and a change from Herdr leaves it.
    operator.command({ command: "focus-pane", direction: "left" });
    expect(zoomedPanes()).toEqual(["shell t1"]);
    operator.layout(layout([space(1, "work", [tab(1, [pane(2), pane(1)]), tab(2, [pane(3), pane(4)])])], { version: 2 }));
    expect(zoomedPanes()).toEqual(["shell t1"]);
    await choose("shell t3");
    expect(zoomedPanes()).toEqual([]);
    await choose("shell t1");
    expect(zoomedPanes()).toEqual(["shell t1"]);
    operator.command({ command: "zoom-pane" });
    expect(zoomedPanes()).toEqual([]);
  });

  it("split, resize, swap, move and hide change nothing", async () => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, FOUR)])])] });
    await open("shell t1");
    await waitFor(() => expect(paneNames()).toHaveLength(4));
    const places = () => panes().map((each) => [each.getAttribute("aria-label"), ...placeOf(each.getAttribute("aria-label")!)]);
    const before = places();
    for (const command of ["split-right", "split-down", "close-pane"]) operator.command({ command });
    operator.command({ command: "swap-pane", direction: "right" });
    for (const type of ["split", "resize", "close"]) fireEvent.click(await screen.findByRole("button", { name: `Terminal ${type}` }));
    for (const name of ["Split right pane shell t2", "Split down pane shell t2"]) {
      const button = screen.getByRole<HTMLButtonElement>("button", { name });
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
    }
    const dividers = [...document.querySelectorAll<HTMLElement>('[role=separator][aria-label="Resize panes"]')];
    expect(dividers.map((each) => [each.tabIndex, each.hasAttribute("inert")])).toEqual([[-1, true], [-1, true], [-1, true]]);
    fireEvent.keyDown(dividers[0]!, { key: "ArrowRight" });
    expect(document.querySelector('[role=region] [draggable="true"]')).toBeNull();
    await act(async () => {});
    expect(places()).toEqual(before);
    expect(focusedPane()).toBe("shell t1");
    expect(operator.created()).toEqual([]);
    expect(window.localStorage.getItem(PANES_KEY)).toBeNull();
  });

  it("a terminal alone on that machine cannot be split either", async () => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, [pane(1)])])])] });
    await open("shell t4");
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Split right pane shell t4" }).disabled).toBe(true));
    operator.command({ command: "split-right" });
    fireEvent.click(await screen.findByRole("button", { name: "Terminal split" }));
    await act(async () => {});
    expect(operator.created()).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("closing ends the terminal after asking, and focuses its neighbour", async () => {
    const operator = installOperator({ layouts: [layout([space(1, "work", [tab(1, FOUR)])])] });
    await open("shell t3");
    await waitFor(() => expect(paneNames()).toHaveLength(4));
    operator.command({ command: "close-terminal" });
    const dialog = await screen.findByRole("dialog", { name: "End terminal" });
    expect(operator.invoke).not.toHaveBeenCalledWith("local-terminal:kill", expect.anything());
    fireEvent.click(within(dialog).getByRole("button", { name: "End terminal" }));
    await waitFor(() => expect(operator.invoke).toHaveBeenCalledWith("local-terminal:kill", { id: "vps/t3" }));
    await waitFor(() => expect(focusedPane()).toBe("shell t2"));
    // Herdr takes the pane out of the layout.
    operator.layout(layout([space(1, "work", [tab(1, [pane(1), pane(2), pane(4)])])], { version: 2 }));
    expect(paneNames()).toEqual(["shell t1", "shell t2", "shell t4"]);
    expect(focusedPane()).toBe("shell t2");
  });
});

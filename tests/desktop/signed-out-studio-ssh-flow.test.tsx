// @vitest-environment jsdom
import React from "react";
import { EventEmitter } from "node:events";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { browseThisComputer, chooseCurrentLocalFolder } from "./studio-folder-browser-fixture";
import { DEFAULT_FIRST_RUN_STATE, DEFAULT_STUDIO_LAYOUT_PREFS, type FirstRunStateV1 } from "@matrix-os/contracts/studio";
import type { LocalMachine, LocalTerminalFact } from "../../desktop/src/shared/local-terminals";
import type { LocalTerminalStreamHandlers } from "@desktop/shared/local-terminal-stream-bridge";
import type { AttachManager } from "@desktop/renderer/src/features/terminal/attach-manager";
import { createLocalTerminalEvents } from "@desktop/main/local-terminals/hc-events";
import { LOCAL_TERMINAL_VERSION } from "@desktop/shared/local-terminals";
import { useStudioShell } from "@desktop/renderer/src/stores/studio/studio-shell";

const ipc = vi.hoisted(() => ({ invoke: vi.fn(), onEvent: vi.fn() }));
vi.mock("@desktop/renderer/src/lib/operator", () => ipc);
vi.mock("@desktop/renderer/src/features/studio/use-desktop-studio-flags", async (load) => ({
  ...(await load<object>()), useDesktopStudioFlags: () => ({ shell: true, firstRun: true }),
}));
vi.mock("@desktop/renderer/src/features/terminal/terminal-runtime", async (load) => {
  const runtime = await load<typeof import("@desktop/renderer/src/features/terminal/terminal-runtime")>();
  return { createPaneAttachManager: (factory?: Parameters<typeof runtime.createPaneAttachManager>[0]) =>
    factory ? runtime.createPaneAttachManager(factory) : { dispose: vi.fn() }, setAlternateTerminalSockets: vi.fn() };
});
vi.mock("@desktop/renderer/src/features/terminal/TerminalView", () => ({
  default: ({ sessionName, active, focused, attachManager }: { sessionName: string; active: boolean; focused: boolean; attachManager?: AttachManager }) => {
    const [output, setOutput] = React.useState("");
    const input = React.useRef<HTMLTextAreaElement>(null);
    const usesHerdr = sessionName.startsWith("studio-herdr:");
    React.useEffect(() => {
      if (!usesHerdr || !active) return;
      attachManager?.attach(sessionName, { onState: (state) => { if (state === "attached") input.current?.focus(); },
        onOutput: (bytes, _seq, written) => { setOutput(typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes)); written?.(); },
        onGap: vi.fn(), onExit: vi.fn() }, { cols: 83, rows: 29 });
      return () => attachManager?.detachActive();
    }, [active, attachManager, sessionName, usesHerdr]);
    return <><span data-focused={focused}>{`Terminal session ${sessionName}`}</span>
      {usesHerdr ? <><textarea ref={input} aria-label="Herdr fixture input" /><output>{output}</output></> : null}</>;
  },
}));

import FirstRunGate from "@desktop/renderer/src/features/first-run/FirstRunGate";
import { useFirstRun } from "@desktop/renderer/src/features/first-run/first-run-store";
import { localStudioComputers, localStudioSidebarComputers } from "@desktop/renderer/src/features/first-run/local-studio-model";

const dns = "linux.fixture.test";
const sshUserTarget = `operator@${dns}`;
const peer = { name: "Linux fixture", dnsName: dns, os: "linux", online: true, tailscaleSsh: true };
const machine = { name: "linux-fixture", target: sshUserTarget, state: "connected", temporary: false } satisfies LocalMachine;
const terminal = (id: string, title: string): LocalTerminalFact => ({
  id, title, terminalName: title, status: "idle", statusAt: null, turn: 0, seenTurn: null, finished: false,
});
const existingTerminal = terminal("t7", "Existing local terminal");
const sshTerminal = terminal("t19", "SSH fixture login");
let savedFirstRun: FirstRunStateV1;
let machines: LocalMachine[];
let createdTerminal: LocalTerminalFact;
let terminalListener: ((value: { terminals: LocalTerminalFact[] }) => void) | undefined;
let allowAdd: boolean;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
  savedFirstRun = { version: 1, completed: true, choice: "this-mac", facts: ["computer-connected"] };
  machines = [];
  createdTerminal = existingTerminal;
  allowAdd = true;
  terminalListener = undefined;
  useFirstRun.setState({ hydrated: false, state: DEFAULT_FIRST_RUN_STATE });
  ipc.invoke.mockReset().mockImplementation(async (channel: string, args: { key?: string; target?: string }) => {
    switch (channel) {
      case "state:get": return { value: args.key === "firstRun" ? savedFirstRun : null };
      case "state:set": return {};
      case "studio:device-id": return { deviceId: "00000000-0000-4000-8000-000000000001" };
      case "studio:herdr-discover": return { status: "ready", sessions: [] };
      case "studio:project-checkout-list": return { status: "ok", result: { projects: [] } };
      case "local-terminal:watch": return { status: "ready", terminals: [existingTerminal] };
      case "local-terminal:agents": return { status: "unavailable" };
      case "local-terminal:create": return { status: "ready", id: createdTerminal.id };
      case "local-terminal:machines": return { status: "ready", machines: [...machines] };
      case "local-terminal:tailscale-peers": return { status: "ready", peers: [peer] };
      case "local-terminal:machine-add":
        if (!allowAdd || args.target !== sshUserTarget) return { ok: false, reason: "unreachable" };
        machines = [machine];
        return { ok: true, machine };
      case "local-terminal:ssh-login": return { status: "ready", id: sshTerminal.id };
      default: throw new Error(`Unexpected IPC ${channel}`);
    }
  });
  ipc.onEvent.mockReset().mockImplementation((channel: string, fn: typeof terminalListener) => {
    if (channel === "local-terminal:facts") terminalListener = fn;
    return () => { if (terminalListener === fn) terminalListener = undefined; };
  });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const studio = () => screen.findByTestId("signed-out-studio");
const shortcutDown = (id: string) => {
  const listeners = ipc.onEvent.mock.calls.filter(([channel]) => channel === "shortcut:action");
  expect(listeners.length).toBeGreaterThan(0);
  act(() => { for (const [, listener] of listeners) listener({ id, phase: "down" }); });
};

it("opens and refocuses the exact original Herdr pane through its typed Space without ending it", async () => {
  const stream = { ack: vi.fn(), close: vi.fn() };
  const originalStream = vi.fn((_id: number, handlers: LocalTerminalStreamHandlers) => {
    const marker = _id === 41 ? "Retained original output" : "Fresh original output after reopen";
    queueMicrotask(() => handlers.output(new TextEncoder().encode(marker)));
    return stream;
  });
  vi.stubGlobal("operator", { localTerminalStream: originalStream });
  const before = ipc.invoke.getMockImplementation()!;
  const terminal = { address: "t7", createdAtMs: 1700000000000, name: "Original preview pane",
    space: { id: "preview-space", name: "External Workspace" }, tab: { id: "preview-tab", name: "Original Herdr tab" } };
  const ref = { profileId: "00000000-0000-4000-8000-000000000001", session: "fixture",
    coreId: "0123456789abcdef0123456789abcdef", address: terminal.address, createdAtMs: terminal.createdAtMs };
  const attaches: unknown[] = [];
  const ready = { status: "ready", sessions: [{ status: "ready", session: ref.session, coreId: ref.coreId, terminals: [terminal, {
      ...terminal, address: "t9", name: "Excluded pane", tab: { id: "excluded-tab", name: "Excluded Herdr tab" },
    }], omissions: [{ address: "t9", reason: "not-live" }],
  }] };
  let inventory: unknown = ready;
  ipc.invoke.mockImplementation(async (method, args) => {
    if (method === "studio:herdr-discover") return structuredClone(inventory);
    if (method === "studio:herdr-attach") {
      attaches.push(args);
      return { ok: true, attachId: 40 + attaches.length };
    }
    if (method === "local-terminal:detach") return { ok: true };
    return before(method, args);
  });
  render(<FirstRunGate />);
  const app = within(await studio());
  fireEvent.click(app.getByRole("button", { name: "Expand This computer" }));
  expandUnsorted("This computer");
  fireEvent.click(app.getByRole("button", { name: "Existing local terminal", exact: true }));
  const privatePane = await app.findByText("Terminal session local:t7");
  fireEvent.click(await app.findByRole("button", { name: "Expand External Workspace" }));
  const open = await app.findByRole("button", { name: "Original Herdr tab", exact: true });
  expect(app.queryByRole("button", { name: "Excluded Herdr tab", exact: true })).not.toBeInTheDocument();
  fireEvent.click(open);
  const attached = await app.findByText(/^Terminal session studio-herdr:/);
  expect(attached).toHaveAttribute("data-focused", "true");
  expect(attached.textContent).toContain("fixture");
  const pane = app.getByRole("tabpanel", { name: "Original preview pane" });
  expect(pane.querySelector("[data-terminal-pane-layout]")).toBeInTheDocument();
  expect(within(pane).queryByRole("button", { name: /Split right/ })).not.toBeInTheDocument();
  expect(await within(pane).findByText("Retained original output")).toBeVisible();
  const input = within(pane).getByRole("textbox", { name: "Herdr fixture input" });
  expect(privatePane).not.toBeVisible();
  expect(input).toHaveFocus();
  const truncated = { ...ready.sessions[0], truncated: true, terminals: [] };
  for (const refresh of [{ status: "unavailable" }, { status: "ready", sessions: [{ session: ref.session, status: "unavailable" }] },
    { status: "ready", sessions: [truncated] }, ready]) {
    inventory = refresh;
    const calls = ipc.invoke.mock.calls.filter(([method]) => method === "studio:herdr-discover").length;
    await act(async () => fireEvent.focus(window));
    expect(ipc.invoke.mock.calls.filter(([method]) => method === "studio:herdr-discover")).toHaveLength(calls + 1);
    expect(input).toHaveFocus();
    expect(pane).toBeVisible();
    expect(ipc.invoke).not.toHaveBeenCalledWith("local-terminal:detach", expect.anything());
  }
  expect(attaches).toEqual([{ ref, cols: 83, rows: 29 }]);
  shortcutDown("terminal.end");
  expect(pane).toBeVisible();
  shortcutDown("tabs.close");
  expect(pane).not.toBeInTheDocument();
  expect(privatePane).toBeVisible();
  expect(ipc.invoke).toHaveBeenCalledWith("local-terminal:detach", { attachId: 41 });
  fireEvent.click(open);
  expect(await app.findByText(attached.textContent!)).toHaveAttribute("data-focused", "true");
  expect(await app.findByText("Fresh original output after reopen")).toBeVisible();
  expect(app.getByRole("textbox", { name: "Herdr fixture input" })).toHaveFocus();
  expect(attaches).toEqual([{ ref, cols: 83, rows: 29 }, { ref, cols: 83, rows: 29 }]);
  expect(privatePane).not.toBeVisible();
  const replacement = { ...terminal, createdAtMs: terminal.createdAtMs + 1_000 };
  inventory = { ...ready, sessions: [{ ...truncated, terminals: [replacement] }] };
  await act(async () => fireEvent.focus(window));
  expect(privatePane).toBeVisible();
  expect(app.queryByText(attached.textContent!)).not.toBeInTheDocument();
  expect(attaches).toHaveLength(2);
  fireEvent.click(await app.findByRole("button", { name: "Original Herdr tab", exact: true }));
  await waitFor(() => expect(attaches).toHaveLength(3));
  expect(attaches[2]).toEqual({ ref: { ...ref, createdAtMs: replacement.createdAtMs }, cols: 83, rows: 29 });
  inventory = { ...ready, sessions: [{ ...truncated, omissions: [{ address: ref.address, reason: "not-live" }] }] };
  await act(async () => fireEvent.focus(window));
  expect(privatePane).toBeVisible();
  expect(app.queryByRole("button", { name: "Original Herdr tab", exact: true })).not.toBeInTheDocument();
  expect(ipc.invoke).toHaveBeenCalledWith("local-terminal:detach", { attachId: 43 });
  expect(ipc.invoke.mock.calls.filter(([method]) => ["local-terminal:attach", "local-terminal:create", "local-terminal:kill", "local-terminal:end"].includes(method))).toEqual([]);
});

it.each([
  { name: "fresh", saved: null, split: 45 },
  { name: "saved 35%", saved: 0.35, split: 35 },
  { name: "saved 62%", saved: 0.62, split: 62 },
])("loads the $name signed-out sidebar split without an initial write", async ({ saved, split }) => {
  const previous = useStudioShell.getState();
  previous.flush();
  useStudioShell.setState({ hydrated: false, layout: DEFAULT_STUDIO_LAYOUT_PREFS });
  const before = ipc.invoke.getMockImplementation()!;
  ipc.invoke.mockImplementation(async (method, args) => {
    if (method === "state:get" && args.key === "studioShell") return { value: saved === null ? null : {
      version: 1, active: false, lastNonStudioView: "desktop", layout: { ...DEFAULT_STUDIO_LAYOUT_PREFS, paneSplit: saved },
    } };
    return before(method, args);
  });
  const view = render(<FirstRunGate />);
  try {
    const app = within(await studio());
    const divider = app.getByRole("separator", { name: "Resize scopes pane" });
    await waitFor(() => expect(useStudioShell.getState().hydrated).toBe(true));
    expect(divider).toHaveAttribute("aria-valuenow", String(split));
    expect(app.getByRole("button", { name: "Computers", exact: true })).toHaveAttribute("aria-expanded", "true");
    expect(app.getByRole("button", { name: "Projects", exact: true })).toHaveAttribute("aria-expanded", "true");
    const writes = () => ipc.invoke.mock.calls.filter(([method, args]) => method === "state:set" && args.key === "studioShell");
    fireEvent.click(app.getByRole("button", { name: "Expand This computer" }));
    Object.defineProperty(divider, "setPointerCapture", { configurable: true, value: vi.fn() });
    Object.defineProperty(divider, "hasPointerCapture", { configurable: true, value: () => true });
    const panes = divider.parentElement!;
    const bounds = vi.spyOn(panes, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 500));
    const pointer = (kind: string, clientY: number) => fireEvent(divider, Object.assign(
      new MouseEvent(kind, { bubbles: true, button: 0, clientY }), { pointerId: 1, isPrimary: true },
    ));
    pointer("pointerdown", 160);
    pointer("pointermove", 161);
    pointer("pointerup", 161);
    act(() => useStudioShell.getState().flush());
    expect(writes()).toHaveLength(0);
    expect(divider).toHaveAttribute("aria-valuenow", String(split));
    bounds.mockRestore();
  } finally { view.unmount(); useStudioShell.setState(previous); }
});

it("keeps the saved split when Sign in selects Studio during layout hydration", async () => {
  const previous = useStudioShell.getState();
  previous.flush();
  useStudioShell.setState({ active: false, hydrated: false, layout: DEFAULT_STUDIO_LAYOUT_PREFS });
  const before = ipc.invoke.getMockImplementation()!;
  const response = Promise.withResolvers<unknown>();
  ipc.invoke.mockImplementation(async (method, args) => {
    if (method === "state:get" && args.key === "studioShell") return response.promise;
    return before(method, args);
  });
  const view = render(<FirstRunGate />);
  try {
    const app = within(await studio());
    const writes = () => ipc.invoke.mock.calls.filter(([method, args]) => method === "state:set" && args.key === "studioShell");
    await waitFor(() => expect(ipc.invoke).toHaveBeenCalledWith("state:get", { key: "studioShell" }));
    fireEvent.click(app.getByRole("button", { name: "Sign in", exact: true }));
    const approval = await screen.findByRole("dialog", { name: "Sign in to Matrix" });
    expect(approval).toBeVisible();
    expect(useStudioShell.getState().active).toBe(true);
    act(() => useStudioShell.getState().flush());
    expect(writes()).toHaveLength(0);
    await act(async () => { response.resolve({ value: {
      version: 1, active: false, lastNonStudioView: "desktop", layout: { ...DEFAULT_STUDIO_LAYOUT_PREFS, paneSplit: 0.62 },
    } }); });
    await waitFor(() => expect(app.getByRole("separator", { name: "Resize scopes pane" })).toHaveAttribute("aria-valuenow", "62"));
    expect(useStudioShell.getState().active).toBe(true);
    act(() => useStudioShell.getState().flush());
    expect(writes()).toHaveLength(1);
    expect(writes()[0]![1].value).toMatchObject({ active: true, layout: { paneSplit: 0.62 } });
    fireEvent.click(within(approval).getByRole("button", { name: "Not now" }));
    const divider = app.getByRole("separator", { name: "Resize scopes pane" });
    fireEvent.keyDown(divider, { key: "ArrowDown" });
    act(() => useStudioShell.getState().flush());
    expect(divider).toHaveAttribute("aria-valuenow", "67");
    expect(writes()).toHaveLength(2);
    expect(writes()[1]![1].value.layout.paneSplit).toBeCloseTo(0.67);
  } finally { view.unmount(); useStudioShell.setState(previous); }
});

it("shows accepted installation Projects without a platform session", async () => {
  const project = { projectId: "proj_native_fixture", name: "Accepted local folder", homeComputerId: "local" };
  const before = ipc.invoke.getMockImplementation()!;
  ipc.invoke.mockImplementation(async (channel, args) => {
    if (channel === "studio:device-id") return { deviceId: "00000000-0000-4000-8000-000000000001" };
    if (channel === "studio:project-checkout-list") return { status: "ok", result: { projects: [project] } };
    return before(channel, args);
  });
  render(<FirstRunGate />);
  const projects = within(within(await studio()).getByRole("region", { name: "Projects" }));
  const row = await projects.findByRole("button", { name: project.name, exact: true });
  expect(row).toHaveAttribute("data-scope-identity", JSON.stringify(["project", project.projectId, "local"]));
  expect(ipc.invoke).toHaveBeenCalledWith("studio:project-checkout-list", {});
});

it("browses and opens an exact local Project from SSH scope without changing the signed-out terminal", async () => {
  machines = [machine];
  const before = ipc.invoke.getMockImplementation()!;
  const ref = { projectId: "proj_signed_out", checkoutId: "checkout_signed_out", computerId: "local" };
  const path = "/home/fixture/projects/account-free";
  const secondRef = { ...ref, checkoutId: "checkout_second" };
  const secondPath = "/home/fixture/projects/account-free-second";
  const projectTerminal = { ...existingTerminal, id: "t42", title: "account-free", terminalName: "account-free" };
  let localFolder = "projects/account-free";
  let originalCheckoutReady = true;
  let pendingFolder: Promise<{ path: string }> | undefined;
  let deferLaunch = false;
  const pendingLaunch = Promise.withResolvers<unknown>();
  let home = false;
  ipc.invoke.mockImplementation(async (method, args) => {
    switch (method) {
      case "studio:list-folders": return { status: "ok", computerId: "local", path: (args as { path: string }).path, entries: [], truncated: false };
      case "studio:project-checkout-resolve": return { status: "ok", result: args.path === "projects/account-free-second"
        ? { ...secondRef, path: secondPath } : { ...ref, path } };
      case "studio:project-checkout-read": return { status: "ok", result: { projectId: ref.projectId, name: "Account-free repository", homeComputerId: home ? "local" : null, homeState: home ? "ready" : "unset",
        checkouts: [{ ...ref, path, git: { branch: "main", ahead: 0, behind: 0, status: "clean" } },
          { ...secondRef, path: secondPath, git: { branch: "second", ahead: 0, behind: 0, status: "clean" } }],
        targets: [{ computerId: "local", state: { status: "ready", checkouts: originalCheckoutReady ? [ref, secondRef] : [secondRef] } }],
      } };
      case "studio:project-checkout-opened":
        expect(args).toEqual(home ? secondRef : ref);
        home = true;
        return { status: "ok", result: { projectId: ref.projectId, homeComputerId: "local" } };
      case "studio:project-checkout-list": return { status: "ok", result: { projects: home ? [{ projectId: ref.projectId, name: "Account-free repository", homeComputerId: "local" }] : [] } };
      case "deeplink:resolve-open-folder":
        expect(args).toEqual({ path });
        return pendingFolder ?? { path: localFolder };
      case "local-terminal:create":
        expect(args).toEqual({ cols: 100, rows: 30, folder: "projects/account-free" });
        if (deferLaunch) return pendingLaunch.promise;
        terminalListener?.({ terminals: [existingTerminal, projectTerminal] });
        return { status: "ready", id: "t42" };
      default: return before(method, args);
    }
  });
  render(<FirstRunGate />);
  const app = within(await studio());
  const upper = within(app.getByRole("region", { name: "Sidebar scopes" }));
  fireEvent.click(await upper.findByRole("button", { name: "Expand This computer" }));
  expandUnsorted("This computer");
  fireEvent.click(upper.getByRole("button", { name: "Existing local terminal", exact: true }));
  const terminal = await app.findByText("Terminal session local:t7");
  fireEvent.click(await upper.findByRole("button", { name: "linux-fixture", exact: true }));
  const projects = within(upper.getByRole("region", { name: "Projects" }));
  const picker = projects.getAllByRole("button", { name: "Open folder…" })[0]!;
  await waitFor(() => expect(picker).toBeEnabled());
  fireEvent.click(picker);
  expect(ipc.invoke).not.toHaveBeenCalledWith("studio:pick-local-project-folder", expect.anything());
  await chooseCurrentLocalFolder("projects/account-free");
  expect(await app.findByRole("heading", { name: "Account-free repository" })).toBeVisible();
  expect(await app.findByText("Home on This computer")).toBeVisible();
  expect(screen.queryByRole("dialog", { name: "Open folder" })).toBeNull();
  expect(within(app.getByRole("tabpanel", { name: "Overview" })).getByText(path)).toBeVisible();
  expect(await projects.findByRole("button", { name: "Account-free repository", exact: true })).toBeVisible();
  expect(ipc.invoke).toHaveBeenCalledWith("studio:project-checkout-opened", ref);
  expect(ipc.invoke).toHaveBeenCalledWith("studio:project-checkout-resolve", { computerId: "local", path: "projects/account-free" });
  expect(terminal).not.toBeVisible();
  fireEvent.click(app.getByRole("tab", { name: /Existing local terminal/ }));
  expect(app.getByText("Terminal session local:t7")).toBe(terminal);
  expect(terminal).toBeVisible();
  fireEvent.click(app.getByRole("tab", { name: /Account-free repository/ }));
  const overview = within(app.getByRole("tabpanel", { name: "Overview" }));
  localFolder = "projects/different-checkout";
  fireEvent.click(overview.getByRole("button", { name: "New terminal" }));
  expect(await overview.findByRole("alert")).toHaveTextContent("Couldn’t start a terminal for this checkout.");
  expect(ipc.invoke).not.toHaveBeenCalledWith("local-terminal:create", expect.anything());
  localFolder = "projects/account-free";
  const heldFolder = Promise.withResolvers<{ path: string }>();
  pendingFolder = heldFolder.promise;
  const folderReads = () => ipc.invoke.mock.calls.filter(([method]) => method === "deeplink:resolve-open-folder").length;
  const beforeReplacement = folderReads();
  fireEvent.click(overview.getByRole("button", { name: "New terminal" }));
  await waitFor(() => expect(folderReads()).toBe(beforeReplacement + 1));
  originalCheckoutReady = false;
  await act(async () => heldFolder.resolve({ path: localFolder }));
  await waitFor(() => expect(overview.queryByRole("alert") !== null
    || ipc.invoke.mock.calls.some(([method]) => method === "local-terminal:create")).toBe(true));
  expect(ipc.invoke).not.toHaveBeenCalledWith("local-terminal:create", expect.anything());
  expect(overview.getByRole("alert")).toHaveTextContent("Couldn’t start a terminal for this checkout.");
  pendingFolder = undefined;
  originalCheckoutReady = true;
  fireEvent.click(overview.getByRole("button", { name: "New terminal" }));
  expect(await app.findByText("Terminal session local:t42")).toHaveAttribute("data-focused", "true");
  fireEvent.click(app.getByRole("tab", { name: /Account-free repository/ }));
  deferLaunch = true;
  fireEvent.click(within(app.getByRole("tabpanel", { name: "Overview" })).getByRole("button", { name: "New terminal" }));
  await waitFor(() => expect(ipc.invoke.mock.calls.filter(([method]) => method === "local-terminal:create")).toHaveLength(2));
  fireEvent.click(picker);
  const secondPicker = await browseThisComputer();
  const secondFolder = "projects/account-free-second";
  const pathInput = await secondPicker.findByRole("textbox", { name: "Folder path" });
  fireEvent.change(pathInput, { target: { value: `~/${secondFolder}` } });
  fireEvent.submit(pathInput.closest("form")!);
  expect(await secondPicker.findByRole("button", { name: "account-free-second", exact: true })).toHaveAttribute("aria-current", "location");
  const openSecond = await secondPicker.findByRole("button", { name: "Open as project" });
  await waitFor(() => expect(openSecond).toBeEnabled());
  fireEvent.click(openSecond);
  await waitFor(() => expect(ipc.invoke).toHaveBeenCalledWith("studio:project-checkout-resolve", { computerId: "local", path: secondFolder }));
  await waitFor(() => expect(ipc.invoke).toHaveBeenCalledWith("studio:project-checkout-opened", secondRef));
  const secondOverview = within(await app.findByRole("tabpanel", { name: "Overview" }));
  expect(await secondOverview.findByText(secondPath)).toBeVisible();
  expect(app.getAllByRole("tab", { name: /Account-free repository/ })).toHaveLength(1);
  await act(async () => {
    terminalListener?.({ terminals: [existingTerminal, projectTerminal, { ...projectTerminal, id: "t43" }] });
    pendingLaunch.resolve({ status: "ready", id: "t43" });
  });
  expect(secondOverview.getByText(secondPath)).toBeVisible();
  expect(app.queryByText("Terminal session local:t43")).toBeNull();
  shortcutDown("tabs.close");
  expect(app.queryByRole("tab", { name: /Account-free repository/ })).toBeNull();
  expect(app.getByText("Terminal session local:t42")).toBeVisible();
  expect(app.queryByText("Terminal session local:t43")).toBeNull();
  expect(ipc.invoke).not.toHaveBeenCalledWith("local-terminal:kill", expect.anything());
});

it("keeps the palette-opened SSH folder browser pinned until an explicit fresh selection", async () => {
  machines = [{ ...machine, coreId: "cafef00d" }];
  const before = ipc.invoke.getMockImplementation()!;
  let mainBindingId = "a".repeat(43);
  let timedOut = false;
  ipc.invoke.mockImplementation(async (method, args) => {
    if (method === "studio:ssh-folder-inventory") return { status: "ok", bindings: [{ computerId: `ssh:${machine.name}`, bindingId: mainBindingId }] };
    if (method === "studio:list-folders") {
      if (args.bindingId !== mainBindingId) return { status: "error", code: "target_changed" };
      if (!timedOut) { timedOut = true; return { status: "error", code: "timeout" }; }
      return { status: "ok", computerId: args.computerId, path: args.path, truncated: false,
        entries: [{ name: "repo", isDir: true, isGitRepo: true, branch: mainBindingId === "a".repeat(43) ? "ssh-release" : "replacement-release" }] };
    }
    return before(method, args);
  });
  render(<FirstRunGate />);
  const app = within(await studio());
  const sshScope = await app.findByRole("button", { name: machine.name, exact: true });
  fireEvent.click(sshScope);
  shortcutDown("nav.palette");
  const palette = within(await screen.findByRole("dialog", { name: "Command palette" }));
  fireEvent.change(palette.getByRole("combobox"), { target: { value: "Open folder" } });
  fireEvent.click(palette.getByRole("option", { name: /Open folder/ }));
  const dialog = within(await screen.findByRole("dialog", { name: "Open folder" }));
  const browse = await dialog.findByRole("button", { name: `Browse ${machine.name}` });
  fireEvent.submit(browse.closest("form")!);
  fireEvent.click(await dialog.findByRole("button", { name: "Retry" }));
  expect(await dialog.findByText("ssh-release")).toBeVisible();
  const requests = () => ipc.invoke.mock.calls.filter(([method]) => method === "studio:list-folders").map(([, request]) => request);
  expect(requests()).toEqual([expect.objectContaining({ computerId: `ssh:${machine.name}`, path: "", bindingId: "a".repeat(43) }),
    expect.objectContaining({ computerId: `ssh:${machine.name}`, path: "", bindingId: "a".repeat(43) })]);
  expect(dialog.getByRole("button", { name: "Open as project" })).toBeDisabled();
  fireEvent.click(dialog.getByRole("option", { name: /repo/ }));
  expect(dialog.getByRole("button", { name: "Open as project" })).toBeEnabled();
  expect(dialog.getByRole("button", { name: "New folder" })).toBeDisabled();

  // Main has a replacement while the mounted machine inventory still shows the old enrollment.
  mainBindingId = "b".repeat(43);
  fireEvent.click(dialog.getByRole("switch", { name: "Hidden folders" }));
  const chooseAgain = await dialog.findByRole("button", { name: "Choose computer" });
  expect(dialog.queryByText("replacement-release")).toBeNull();
  expect(requests()).toHaveLength(3);
  expect(ipc.invoke).toHaveBeenCalledWith("studio:list-folders", expect.objectContaining({ computerId: `ssh:${machine.name}`, includeHidden: true, bindingId: "a".repeat(43) }));
  // The actual raw route changed. The displayed machine fields stay the same.
  fireEvent.click(chooseAgain);
  const browseAgain = await dialog.findByRole("button", { name: `Browse ${machine.name}` });
  await waitFor(() => expect(browseAgain).toBeEnabled());
  fireEvent.submit(browseAgain.closest("form")!);
  expect(await dialog.findByText("replacement-release")).toBeVisible();
  expect(ipc.invoke.mock.calls.filter(([method]) => method === "studio:ssh-folder-inventory")).toHaveLength(2);
  expect(ipc.invoke).toHaveBeenCalledWith("studio:list-folders", expect.objectContaining({ computerId: `ssh:${machine.name}`, path: "", bindingId: "b".repeat(43) }));
  expect(ipc.invoke).not.toHaveBeenCalledWith("studio:list-folders", expect.objectContaining({ computerId: "local" }));
  expect(ipc.invoke).not.toHaveBeenCalledWith("studio:pick-local-project-folder", expect.anything());
  expect(ipc.invoke).not.toHaveBeenCalledWith("studio:project-checkout-resolve", expect.anything());
});

it.each([false, true])("carries the exact selected SSH proof through Project admission (retired: %s)", async (retired) => {
  machines = [machine];
  const before = ipc.invoke.getMockImplementation()!;
  const computerId = `ssh:${machine.name}`;
  const expectedBinding = { computerId, bindingId: "a".repeat(43) };
  const ref = { projectId: "proj_ssh_browse", checkoutId: "checkout_ssh_browse", computerId };
  const title = "Saved SSH repository";
  const path = "repo";
  let home = false;
  const checkout = Promise.withResolvers<unknown>();
  ipc.invoke.mockImplementation(async (method, args) => {
    switch (method) {
      case "studio:ssh-folder-inventory": return { status: "ok", bindings: [expectedBinding] };
      case "studio:list-folders": {
        expect(args).toMatchObject({ computerId, bindingId: expectedBinding.bindingId });
        return { status: "ok", computerId, path: "", truncated: false, entries: [{ name: "repo", isDir: true, isGitRepo: true, branch: "ssh-release" }] };
      }
      case "studio:project-checkout-resolve":
        expect(args).toEqual({ computerId, path: "repo", expectedBinding });
        return checkout.promise;
      case "studio:project-checkout-read": return { status: "ok", result: { projectId: ref.projectId, name: title,
        homeComputerId: home ? computerId : null, homeState: home ? "ready" : "unset",
        checkouts: [{ ...ref, path, git: { branch: "ssh-release", ahead: null, behind: null, status: "unavailable" } }],
        targets: [{ computerId, state: { status: "ready", checkouts: [ref] } }],
      } };
      case "studio:project-checkout-opened":
        expect(args).toEqual({ ...ref, expectedBinding });
        home = true;
        return { status: "ok", result: { projectId: ref.projectId, homeComputerId: computerId } };
      case "studio:project-checkout-list": return { status: "ok", result: { projects: home ? [{ projectId: ref.projectId, name: title, homeComputerId: computerId }] : [] } };
      default: return before(method, args);
    }
  });
  render(<FirstRunGate />);
  const app = within(await studio());
  fireEvent.click(await app.findByRole("button", { name: machine.name, exact: true }));
  const projects = within(app.getByRole("region", { name: "Projects" }));
  fireEvent.click(projects.getAllByRole("button", { name: "Open folder…" })[0]!);
  const dialog = within(await screen.findByRole("dialog", { name: "Open folder" }));
  const browse = await dialog.findByRole("button", { name: `Browse ${machine.name}` });
  fireEvent.submit(browse.closest("form")!);
  fireEvent.click(await dialog.findByRole("option", { name: /repo/ }));
  const open = dialog.getByRole("button", { name: "Open as project" });
  expect(open).toBeEnabled();
  fireEvent.click(open);
  await waitFor(() => expect(ipc.invoke).toHaveBeenCalledWith("studio:project-checkout-resolve", { computerId, path: "repo", expectedBinding }));
  if (retired) fireEvent.click(scopes().getByRole("button", { name: "All", exact: true }));
  await act(async () => { checkout.resolve({ status: "ok", result: { ...ref, path } }); });
  if (retired) {
    expect(app.queryByRole("heading", { name: title })).toBeNull();
    expect(ipc.invoke).not.toHaveBeenCalledWith("studio:project-checkout-read", expect.anything());
    expect(ipc.invoke).not.toHaveBeenCalledWith("studio:project-checkout-opened", expect.anything());
  } else {
    expect(ipc.invoke).toHaveBeenCalledWith("studio:project-checkout-read", { projectId: ref.projectId, expectedBinding });
    expect(ipc.invoke).toHaveBeenCalledWith("studio:project-checkout-opened", { ...ref, expectedBinding });
    expect(await app.findByRole("heading", { name: title })).toBeVisible();
    expect(await projects.findByRole("button", { name: title, exact: true })).toBeVisible();
    expect(app.getByText(`Home on ${machine.name}`)).toBeVisible();
    const overview = within(app.getByRole("tabpanel", { name: "Overview" }));
    expect(overview.getByText(`~/${path}`)).toBeVisible();
    expect(overview.getByText("ssh-release")).toBeVisible();
    expect(overview.queryByRole("button", { name: "New terminal" })).toBeNull();
    fireEvent.click(app.getByRole("tab", { name: "Checkouts" }));
    expect(app.getByText("Git status unavailable")).toBeVisible();
  }
});

it("ends a signed-out SSH shell from the mounted pane close button and drops its row on the native fact", async () => {
  machines = [machine];
  render(<FirstRunGate />);
  await status(2);
  const remote = { ...terminal("linux-fixture/t27", "Remote deploy shell"), foreground: { name: "bash" } };
  act(() => terminalListener?.({ terminals: [existingTerminal, remote] }));
  const baseInvoke = ipc.invoke.getMockImplementation()!;
  ipc.invoke.mockImplementation(async (channel, args) => {
    if (channel === "local-terminal:kill") {
      terminalListener?.({ terminals: [existingTerminal, { ...remote, finished: true }] });
      return { ok: true };
    }
    return baseInvoke(channel, args);
  });
  expandScope("linux-fixture");
  expandUnsorted("linux-fixture");
  const remoteRow = terminalTab("Remote deploy shell");
  expect(remoteRow).toHaveAttribute("title", "linux-fixture/t27");
  fireEvent.click(remoteRow);
  expect(await screen.findByText("Terminal session local:linux-fixture/t27")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close pane Remote deploy shell" }));
  await waitFor(() => expect(remoteRow).not.toBeInTheDocument());
  expect(ipc.invoke).toHaveBeenCalledWith("local-terminal:kill", { id: "linux-fixture/t27" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByText("Terminal session local:linux-fixture/t27")).toBeNull();
});

it("ends a signed-out final pane on Cmd+W only after the running program is confirmed", async () => {
  render(<FirstRunGate />);
  const root = within(await studio());
  const busy = { ...existingTerminal, foreground: { name: "node" } };
  act(() => terminalListener?.({ terminals: [busy] }));
  expandScope("This computer");
  expandUnsorted("This computer");
  const row = terminalTab("Existing local terminal");
  fireEvent.click(row);
  const pane = root.getByText("Terminal session local:t7");
  shortcutDown("tabs.close");
  const confirm = screen.getByRole("alertdialog", { name: "End Existing local terminal?" });
  expect(confirm).toHaveTextContent("node is still running.");
  fireEvent.click(within(confirm).getByRole("button", { name: "Keep" }));
  expect(pane).toBeVisible();
  expect(row).toBeVisible();
  expect(ipc.invoke).not.toHaveBeenCalledWith("local-terminal:kill", expect.anything());

  const baseInvoke = ipc.invoke.getMockImplementation()!;
  let settle!: (result: { ok: boolean }) => void;
  ipc.invoke.mockImplementation(async (channel, args) => {
    if (channel === "local-terminal:kill") return new Promise((resolve) => { settle = resolve; });
    return baseInvoke(channel, args);
  });
  shortcutDown("tabs.close");
  fireEvent.click(screen.getByRole("button", { name: "End" }));
  expect(ipc.invoke).toHaveBeenCalledWith("local-terminal:kill", { id: "t7", expected: { foreground: { name: "node" } } });
  expect(pane).toBeVisible();
  await act(async () => { settle({ ok: true }); });
  expect(pane).not.toBeInTheDocument();
  act(() => terminalListener?.({ terminals: [{ ...busy, finished: true }] }));
  expect(row).not.toBeInTheDocument();
});

it("retires a signed-out final-pane confirmation when the pane gets a sibling", async () => {
  const busy = { ...existingTerminal, foreground: { name: "node" } };
  createdTerminal = terminal("t8", "New sibling");
  render(<FirstRunGate />);
  const root = within(await studio());
  act(() => terminalListener?.({ terminals: [busy] }));
  expandScope("This computer");
  expandUnsorted("This computer");
  fireEvent.click(terminalTab("Existing local terminal"));
  const source = root.getByText("Terminal session local:t7");
  shortcutDown("tabs.close");
  const confirm = screen.getByRole("alertdialog");
  const baseInvoke = ipc.invoke.getMockImplementation()!;
  ipc.invoke.mockImplementation(async (channel, args) => channel === "local-terminal:kill" ? { ok: false } : baseInvoke(channel, args));
  await act(async () => { fireEvent.click(root.getByRole("button", { name: "Split down pane Existing local terminal" })); });
  act(() => terminalListener?.({ terminals: [busy, createdTerminal] }));
  const sibling = await root.findByText("Terminal session local:t8");
  await act(async () => { fireEvent.click(within(confirm).getByRole("button", { name: "End" })); });
  expect(source).toBeVisible();
  expect(sibling).toBeVisible();
  expect(ipc.invoke).not.toHaveBeenCalledWith("local-terminal:kill", expect.anything());
});

it("ends a signed-out running program from the row menu", async () => {
  render(<FirstRunGate />);
  await studio();
  const busy = { ...existingTerminal, foreground: { name: "node" } };
  act(() => terminalListener?.({ terminals: [busy] }));
  expandScope("This computer");
  expandUnsorted("This computer");
  const row = terminalTab("Existing local terminal");
  fireEvent.contextMenu(row);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Close terminal" }));
  const confirm = screen.getByRole("alertdialog", { name: "End Existing local terminal?" });
  expect(confirm).toHaveTextContent("node is still running.");
  expect(ipc.invoke).not.toHaveBeenCalledWith("local-terminal:kill", expect.anything());
  const baseInvoke = ipc.invoke.getMockImplementation()!;
  ipc.invoke.mockImplementation(async (channel, args) => {
    if (channel === "local-terminal:kill") {
      terminalListener?.({ terminals: [] });
      return { ok: true };
    }
    return baseInvoke(channel, args);
  });
  fireEvent.click(within(confirm).getByRole("button", { name: "End" }));
  await waitFor(() => expect(confirm).not.toBeInTheDocument());
  expect(ipc.invoke).toHaveBeenCalledWith("local-terminal:kill", { id: "t7" });
  expect(row).not.toBeInTheDocument();
});

const dialog = () => screen.findByRole("dialog", { name: "Add machine" });
const status = (count: number) => screen.findByLabelText(new RegExp(`^Computers: ${count} computers? · Not signed in$`));

function scopes() {
  return within(screen.getByRole("region", { name: "Sidebar scopes" }));
}

function expandScope(label: string) {
  fireEvent.click(scopes().getByRole("button", { name: `Expand ${label}`, exact: true }));
}

function computerBranch(label: string) {
  return within(scopes().getByRole("button", { name: label, exact: true }).closest("li")!);
}

function expandUnsorted(computer: string) {
  fireEvent.click(computerBranch(computer).getByRole("button", { name: "Expand Unsorted", exact: true }));
}

function terminalTab(label: string) {
  return scopes().getByRole("button", { name: label, exact: true });
}

it("projects bounded native status timestamps without changing local or exact SSH row IDs", () => {
  const observed = Date.UTC(2026, 11, 1);
  const rows = [
    { ...existingTerminal, statusAt: observed },
    { ...terminal("linux-fixture/t7", "Remote"), statusAt: observed + 1_000 },
    { ...terminal("t8", "Future"), statusAt: Number.MAX_SAFE_INTEGER },
    terminal("t9", "Unobserved"),
  ];
  const computers = localStudioComputers("Linux", rows, [machine]);
  const sources = localStudioSidebarComputers(computers, new Map(rows.map((row) => [row.id, row])), observed + 60_000);
  const terminals = sources.flatMap((source) => source.terminals);
  expect(terminals.find((item) => item.id === "t7")?.updatedAt).toBe("2026-12-01T00:00:00.000Z");
  expect(terminals.find((item) => item.id === "linux-fixture/t7")?.updatedAt).toBe("2026-12-01T00:00:01.000Z");
  expect(terminals.find((item) => item.id === "t8")?.updatedAt).toBeUndefined();
  expect(terminals.find((item) => item.id === "t9")?.updatedAt).toBeUndefined();
});

it("keeps native folder label hints out of navigable sidebar folder fields", () => {
  const updatedAt = "2026-12-11T12:00:00.000Z";
  const facts: LocalTerminalFact[] = [
    { ...terminal("t7", "1"), folder: "ignored", currentFolder: { cwd: "projects/local-checks", updatedAt }, launch: { cwd: "/home/fixture/projects/start" } },
    { ...terminal("linux-fixture/t7", "1"), folder: "remote-checks" },
    { ...terminal("t8", "2"), folder: "ignored", launch: { cwd: "/home/fixture/projects/launch-checks" } },
  ];
  const tree = localStudioComputers("linux", facts, [machine]);
  const sources = localStudioSidebarComputers(tree, new Map(facts.map((fact) => [fact.id, fact])), Date.parse(updatedAt));
  const [local, ssh] = sources;
  expect(ssh?.terminals[0]?.currentFolder).toBeUndefined();
  expect(local?.terminals.find(({ id }) => id === "t8")?.cwd).toBeUndefined();
  expect(local?.terminals.find(({ id }) => id === "t7")).toMatchObject({ title: "1", agentFolderLabel: "local-checks" });
  expect(local?.terminals.find(({ id }) => id === "t8")).toMatchObject({ title: "2", agentFolderLabel: "launch-checks" });
  expect(ssh?.terminals[0]).toMatchObject({ id: "linux-fixture/t7", title: "1", agentFolderLabel: "remote-checks" });
});

it("shows the saved SSH folder label and reopens its exact Agents pane", async () => {
  machines = [machine];
  render(<FirstRunGate />);
  const app = within(await studio());
  await status(2);
  const foreground = { name: "codex", agent: "codex" };
  act(() => terminalListener?.({ terminals: [
    { ...terminal("t7", "1"), currentFolder: { cwd: "projects/local-checks", updatedAt: new Date().toISOString() }, foreground },
    { ...terminal("linux-fixture/t7", "1"), terminalNameSource: "user", space: { id: "sp_night", name: "Night shift" },
      tab: { id: "tb_review", name: "1" }, folder: "remote-checks", foreground },
  ] }));
  const agents = within(app.getByRole("tree", { name: "Sessions" }));
  const local = agents.getByRole("treeitem", { name: /^local-checks/ });
  const ssh = agents.getByRole("treeitem", { name: /^remote-checks/ });
  expect(ssh).toHaveAttribute("id", "st-row-t:ssh:linux-fixture:linux-fixture/t7");
  expect(local).toHaveAttribute("aria-selected", "false");
  expandScope(machine.name);
  fireEvent.click(scopes().getByRole("button", { name: "Expand Night shift" }));
  expect(terminalTab("1")).toHaveAttribute("title", "linux-fixture/t7");
  fireEvent.contextMenu(ssh);
  const menu = within(await screen.findByRole("menu"));
  expect(menu.getByRole("menuitem", { name: "Close terminal" })).toBeVisible();
  expect(menu.queryByRole("menuitem", { name: /Open folder/ })).toBeNull();
  fireEvent.keyDown(menu.getByRole("menuitem", { name: "Close terminal" }), { key: "Escape" });
  fireEvent.click(ssh);
  expect(await app.findByText("Terminal session local:linux-fixture/t7")).toHaveAttribute("data-focused", "true");
  expect(app.getByRole("button", { name: "Close pane 1" })).toBeVisible();
  expect(ssh).toHaveAttribute("aria-selected", "true");
  expect(local).toHaveAttribute("aria-selected", "false");
});

it("keeps the local terminal service idle until a Welcome choice needs it", async () => {
  savedFirstRun = DEFAULT_FIRST_RUN_STATE;
  render(<FirstRunGate />);
  expect(await screen.findByRole("heading", { name: "Welcome to Matrix" })).toBeVisible();
  expect(ipc.invoke).not.toHaveBeenCalledWith("local-terminal:machines", {});
  expect(ipc.invoke).not.toHaveBeenCalledWith("local-terminal:watch", {});
  fireEvent.click(screen.getByRole("button", { name: /^Add an SSH server/ }));
  expect(await dialog()).toBeVisible();
  await waitFor(() => expect(ipc.invoke).toHaveBeenCalledWith("local-terminal:machines", {}));
});

it("keeps local checklist progress after sign-out and shows the account as optional", async () => {
  savedFirstRun.facts = ["computer-connected", "terminal-opened", "agent-started", "project-opened", "signed-in"];
  render(<FirstRunGate />);
  expect(await status(1)).toBeVisible();
  const checklist = within(await screen.findByRole("region", { name: "Set up Matrix" }));
  expect(checklist.getByText("4 of 5")).toBeVisible();
  expect(checklist.getAllByLabelText("Done")).toHaveLength(4);
  const account = checklist.getByText("Matrix account").closest("li")!;
  expect(within(account).getByLabelText("Not done")).toBeInTheDocument();
  expect(account).toHaveTextContent("Optional: sign in for Matrix computers and your phone.");
  expect(useFirstRun.getState().state.facts).toEqual(savedFirstRun.facts);
  expect(ipc.invoke.mock.calls.some(([channel, payload]) => channel === "state:set" && payload.key === "firstRun")).toBe(false);
});

it.each(["Add an SSH server", "Add a computer"])("opens the account-free SSH form from %s", async (entry) => {
  render(<FirstRunGate />);
  const signedOut = within(await studio());
  fireEvent.click(signedOut.getByRole("button", { name: entry, exact: true }));
  const form = await dialog();
  expect(within(form).getByRole("textbox", { name: "ssh address" })).toBeVisible();
  expect(screen.queryByRole("dialog", { name: "Sign in to Matrix" })).not.toBeInTheDocument();
  fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
  expect(signedOut.getByText("Open a local terminal, connect to an SSH server, or run an installed coding agent. No Matrix account needed.")).toBeVisible();
  fireEvent.click(signedOut.getByRole("button", { name: "Sign in", exact: true }));
  expect(await screen.findByRole("dialog", { name: "Sign in to Matrix" })).toBeVisible();
});

it("retries a discovered Tailnet peer with an explicit user and retains its transport", async () => {
  render(<FirstRunGate />);
  fireEvent.click(within(await studio()).getByRole("button", { name: "Add an SSH server" }));
  const form = within(await dialog());
  fireEvent.click(await form.findByRole("button", { name: "Add Linux fixture" }));
  expect(await form.findByRole("alert")).toHaveTextContent("Couldn't reach it over ssh");
  expect(ipc.invoke).toHaveBeenCalledWith("local-terminal:machine-add", { target: dns, name: "linux-fixture", ssh: { tailscaleSsh: true } });
  const address = form.getByRole("textbox", { name: "ssh address" });
  expect(address).toHaveValue(dns);
  fireEvent.change(address, { target: { value: sshUserTarget } });
  fireEvent.click(form.getByRole("button", { name: "Add", exact: true }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add machine" })).not.toBeInTheDocument());
  expect(ipc.invoke).toHaveBeenCalledWith("local-terminal:machine-add", { target: sshUserTarget, name: "linux-fixture", ssh: { tailscaleSsh: true } });
  expect(await status(2)).toBeVisible();
});

it("shows a successfully added SSH machine without a window refocus", async () => {
  render(<FirstRunGate />);
  fireEvent.click(within(await studio()).getByRole("button", { name: "Add a computer" }));
  const form = within(await dialog());
  fireEvent.change(form.getByRole("textbox", { name: "ssh address" }), { target: { value: sshUserTarget } });
  fireEvent.click(form.getByRole("button", { name: "Add", exact: true }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add machine" })).not.toBeInTheDocument());
  expect(await status(2)).toBeVisible();
  expect(scopes().getByRole("button", { name: "linux-fixture", exact: true })).toBeVisible();
});

it("uses the verified local folder for the V1 terminal label without inventing a Project", async () => {
  machines = [machine];
  render(<FirstRunGate />);
  await status(2);
  expect(scopes().getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
  const updatedAt = new Date().toISOString();
  act(() => terminalListener?.({ terminals: [
    { ...existingTerminal, title: "operator@local:~", terminalName: undefined, program: "zsh", currentFolder: { cwd: "projects/tools", updatedAt } },
    { ...terminal("linux-fixture/t7", "operator@remote:~"), terminalName: undefined, program: "bash", status: "working", statusAt: Date.now(), turn: 1 },
  ] }));

  const projectScopes = within(scopes().getByRole("region", { name: "Projects" }));
  expect(projectScopes.queryByRole("button", { name: /tools/ })).toBeNull();
  const sessions = within(screen.getByRole("tree", { name: "Sessions" }));
  expect(sessions.queryAllByRole("treeitem")).toHaveLength(0);
  expandScope("This computer");
  expandScope("linux-fixture");
  expandUnsorted("This computer");
  expandUnsorted("linux-fixture");
  expect(scopes().queryByText(/operator@|^Home$|^Workspace$|^Working$|^Idle$/)).not.toBeInTheDocument();
  expect(terminalTab("tools")).toHaveAttribute("title", "t7");
  const remoteShell = terminalTab("Open terminal linux-fixture/t7");
  expect(remoteShell).toHaveAttribute("title", "linux-fixture/t7");
  expect(remoteShell).not.toHaveTextContent(/Unnamed terminal|linux-fixture\/t7/);
  expect(remoteShell.querySelector('[data-status="working"]')).not.toBeNull();
  fireEvent.click(remoteShell);
  expect(await screen.findByText("Terminal session local:linux-fixture/t7")).toHaveAttribute("data-focused", "true");
  expect(screen.getByRole("button", { name: "Find in linux-fixture/t7" })).toBeVisible();
  expect(ipc.invoke).not.toHaveBeenCalledWith("local-terminal:create", expect.anything());
});

it("uses verified native space, tab and name facts without merging a matching SSH tab", async () => {
  machines = [machine];
  render(<FirstRunGate />);
  await status(2);
  const nativeTab = { id: "build-tab", name: "Imported build tab" };
  act(() => terminalListener?.({ terminals: [
    { ...terminal("t7", "operator@local:~"), terminalName: "Owner build terminal", space: { id: "build-space", name: "Build workspace" }, tab: nativeTab,
      agentSessionTitle: "Previous build", agent: "codex", foreground: { name: "bash" } },
    { ...terminal("linux-fixture/t7", "operator@remote:~"), terminalName: undefined, tab: { ...nativeTab, name: null },
      agentSessionTitle: "Remote build turn", foreground: { name: "node", agent: "claude" } },
  ] }));

  const sessions = within(screen.getByRole("tree", { name: "Sessions" }));
  expect(sessions.queryByRole("treeitem", { name: /Owner build terminal|Previous build/ })).toBeNull();
  expandScope("This computer");
  expandScope("Build workspace");
  expandScope("linux-fixture");
  expandUnsorted("linux-fixture");
  const localTab = terminalTab("Imported build tab");
  expect(localTab).toHaveAttribute("title", "t7");
  expect(terminalTab("Remote build turn")).toHaveAttribute("title", "linux-fixture/t7");
  const remoteRow = sessions.getByRole("treeitem", { name: /^Remote build turn, claude/ });
  expect(sessions.getAllByRole("treeitem")).toEqual([remoteRow]);
  expect(within(remoteRow).getByRole("img", { name: "Claude Code" })).toBeVisible();
  expect(sessions.queryByText(/operator@/)).not.toBeInTheDocument();
  fireEvent.click(localTab);
  expect(await screen.findByText("Terminal session local:t7")).toHaveAttribute("data-focused", "true");
  expect(screen.getByRole("button", { name: "Find in Owner build terminal" })).toBeVisible();
  fireEvent.click(remoteRow);
  expect(await screen.findByText("Terminal session local:linux-fixture/t7")).toHaveAttribute("data-focused", "true");
  expect(screen.getByRole("tab", { name: /Remote build turn/ })).toHaveAttribute("aria-selected", "true");
});

it("keeps native Herdr names and folder names through the mounted V1 facts path", async () => {
  const core = Object.assign(new EventEmitter(), { write: vi.fn(), destroy: vi.fn() });
  const events = createLocalTerminalEvents({
    open: () => core, expectedVersion: LOCAL_TERMINAL_VERSION, homePath: "/Users/fixture",
    onChange: (terminals) => terminalListener?.({ terminals }),
  });
  const reply = (id: number, result: unknown) => core.emit("data", Buffer.from(`${JSON.stringify({ id, result })}\n`));
  try {
    render(<FirstRunGate />);
    await studio();
    events.start();
    reply(1, { version: LOCAL_TERMINAL_VERSION, generation: 1 });
    reply(2, { terminals: [
      { address: "t7", state: "live", created_ms: 10, name: "home", title: "Home",
        labels: { where: "Factory / Worker" }, foreground: { name: "zsh", cwd: "/Users/fixture" } },
      { address: "t8", state: "live", created_ms: 11, name: "Home", title: "Home",
        foreground: { name: "zsh", cwd: "/Users/fixture/projects/billing" } },
      { address: "t9", state: "live", created_ms: 12, name: "home", title: "Home",
        labels: { "herdr.space": "sp_verified", "herdr.tab": "tb_shell", where: "Verified workspace / Workspace shell" } },
      { address: "t10", state: "live", created_ms: 13, name: "home-4", title: "Home",
        labels: { "herdr.space": "sp_verified", "herdr.tab": "tb_data", where: "Verified workspace / Data shell" } },
      { address: "t11", state: "live", created_ms: 14, name: "home-5", title: "Home",
        labels: { "herdr.space": "sp_other", "herdr.tab": "tb_shell", where: "Verified workspace / Other shell" } },
    ] });
    await waitFor(() => expect(events.facts()).toHaveLength(5));
    expandScope("This computer");
    expandUnsorted("This computer");
    await waitFor(() => expect(scopes().getAllByRole("button", { name: "Verified workspace", exact: true })).toHaveLength(2));
    const spaces = scopes().getAllByRole("button", { name: "Verified workspace", exact: true });
    expect(new Set(spaces.map((space) => space.getAttribute("data-scope-identity"))).size).toBe(2);
    scopes().getAllByRole("button", { name: "Expand Verified workspace", exact: true }).forEach((button) => fireEvent.click(button));
    expect(terminalTab("Workspace shell")).toHaveAttribute("title", "t9");
    expect(terminalTab("Data shell")).toHaveAttribute("title", "t10");
    expect(terminalTab("Other shell")).toHaveAttribute("title", "t11");
    // Display labels alone do not prove which native workspace owns this pane.
    expect(scopes().queryByRole("button", { name: "Factory", exact: true })).toBeNull();
    expect(scopes().queryByRole("button", { name: /^home$/i })).toBeNull();
    expect(terminalTab("Worker")).toHaveAttribute("title", "t7");
    expect(terminalTab("billing")).toHaveAttribute("title", "t8");

    for (const name of ["Home", "Home-4"]) {
      core.emit("data", Buffer.from(`${JSON.stringify({ method: "event", params: {
        type: "labels", terminal: "t8", data: { labels: { "matrix.title": name, "matrix.title.source": "user" } },
      } })}\n`));
      await waitFor(() => expect(terminalTab(name)).toHaveAttribute("title", "t8"));
    }
    expect(scopes().queryByRole("button", { name: "billing", exact: true })).toBeNull();
  } finally { events.stop(); }
});

it("uses the same meaningful Herdr tab name in Workspace and the pane when the terminal name is generic", async () => {
  render(<FirstRunGate />);
  await studio();
  act(() => terminalListener?.({ terminals: [{
    ...existingTerminal, terminalName: "Terminal", tab: { id: "release-tab", name: "Release prep" }, agentSessionTitle: "Old release topic",
  }] }));
  expandScope("This computer");
  expandUnsorted("This computer");
  const row = terminalTab("Release prep");
  fireEvent.click(row);
  expect(screen.getByRole("button", { name: "Find in Release prep" })).toBeVisible();
  expect(scopes().queryByRole("button", { name: "Old release topic", exact: true })).toBeNull();
});

it("shows only the scoped current action of a live signed-out SSH terminal", async () => {
  machines = [machine];
  render(<FirstRunGate />);
  await status(2);
  const remote: LocalTerminalFact = {
    ...terminal("linux-fixture/t27", "Review checkout"),
    status: "working", statusAt: Date.now(), turn: 1, agent: "codex",
    foreground: { name: "codex", agent: "codex" }, statusMessage: "Previous status line",
    currentAction: { text: "Running license checks", state: "working", source: "program-report" },
  };
  act(() => terminalListener?.({ terminals: [remote] }));
  const row = screen.getByRole("treeitem", { name: /^Review checkout/ });
  expect(within(row).getByText("Running license checks")).toBeVisible();
  expect(within(row).queryByText("Previous status line")).toBeNull();
  act(() => terminalListener?.({ terminals: [{ ...remote, foreground: null, currentAction: undefined }] }));
  expect(row).not.toBeInTheDocument();
  expect(screen.queryByText("Running license checks")).toBeNull();
  expect(screen.queryByText("Previous status line")).toBeNull();
  expandScope("linux-fixture");
  expandUnsorted("linux-fixture");
  fireEvent.click(terminalTab("Review checkout"));
  expect(await screen.findByText("Terminal session local:linux-fixture/t27")).toBeVisible();
});

it("keeps a disconnected SSH terminal on shell until a fresh foreground observation", async () => {
  machines = [machine];
  render(<FirstRunGate />);
  await status(2);
  const remote = { ...terminal("linux-fixture/t7", "Build shell"), agent: "codex" as const, program: "codex" };
  const sessions = within(screen.getByRole("tree", { name: "Sessions" }));
  const row = () => sessions.queryByRole("treeitem", { name: /^Build shell/ });
  act(() => terminalListener?.({ terminals: [remote] }));
  expect(row()).toBeNull();
  expandScope("linux-fixture");
  expandUnsorted("linux-fixture");
  const upperTab = terminalTab("Build shell");
  expect(upperTab).toHaveAttribute("title", "linux-fixture/t7");
  act(() => terminalListener?.({ terminals: [{ ...remote, foreground: null }] }));
  expect(row()).toBeNull();
  expect(terminalTab("Build shell")).toBe(upperTab);
  act(() => terminalListener?.({ terminals: [{ ...remote, foreground: { name: "bash" } }] }));
  expect(row()).toBeNull();
  act(() => terminalListener?.({ terminals: [{ ...remote, foreground: { name: "codex", agent: "codex" } }] }));
  const agent = sessions.getByRole("treeitem", { name: /^Build shell/ });
  expect(within(agent).getByRole("img", { name: "Codex" })).toBeVisible();
  act(() => terminalListener?.({ terminals: [{ ...remote, foreground: null }] }));
  expect(agent).not.toBeInTheDocument();
  expect(terminalTab("Build shell")).toBe(upperTab);
});

it("selects a native V1 computer scope without opening work and then reopens an exact SSH row", async () => {
  machines = [machine];
  render(<FirstRunGate />);
  const app = within(await studio());
  await status(2);
  act(() => terminalListener?.({ terminals: [
    existingTerminal, terminal("linux-fixture/t7", "Remote V1 shell"),
    { ...terminal("t8", "Local agent"), foreground: { name: "pi", agent: "pi" } },
    { ...terminal("linux-fixture/t8", "Remote agent"), foreground: { name: "codex", agent: "codex" } },
  ] }));
  const agents = within(app.getByRole("tree", { name: "Sessions" }));
  expect(agents.getByRole("treeitem", { name: /^Local agent/ })).toBeVisible();
  expect(agents.getByRole("treeitem", { name: /^Remote agent/ })).toBeVisible();
  expect(agents.queryByRole("treeitem", { name: /^Existing local terminal|^Remote V1 shell/ })).toBeNull();

  const scope = scopes().getByRole("button", { name: "linux-fixture", exact: true });
  fireEvent.click(scope);
  expect(scope).toHaveAttribute("aria-pressed", "true");
  expect(agents.queryByRole("treeitem", { name: /^Local agent/ })).toBeNull();
  expect(agents.getByRole("treeitem", { name: /^Remote agent/ })).toBeVisible();
  expect(app.queryByText(/^Terminal session /)).toBeNull();
  expect(app.getAllByRole("separator").some((separator) => separator.getAttribute("aria-orientation") === "horizontal")).toBe(true);
  expandScope("linux-fixture");
  const unsorted = computerBranch("linux-fixture").getByRole("button", { name: "Unsorted", exact: true });
  fireEvent.click(unsorted);
  expect(unsorted).toHaveAttribute("aria-pressed", "true");
  expect(agents.getByRole("treeitem", { name: /^Remote agent/ })).toBeVisible();
  expect(agents.queryByRole("treeitem", { name: /^Local agent/ })).toBeNull();
  expect(app.queryByText(/^Terminal session /)).toBeNull();
  expandUnsorted("linux-fixture");
  const row = terminalTab("Remote V1 shell");
  expect(row).toHaveAttribute("title", "linux-fixture/t7");
  fireEvent.click(row);
  expect(await app.findByText("Terminal session local:linux-fixture/t7")).toHaveAttribute("data-focused", "true");
  fireEvent.click(scopes().getByRole("button", { name: "All", exact: true }));
  expect(agents.getByRole("treeitem", { name: /^Local agent/ })).toBeVisible();
  const pane = app.getByText("Terminal session local:linux-fixture/t7");
  fireEvent.click(row);
  expect(app.getByText("Terminal session local:linux-fixture/t7")).toBe(pane);
  expect(app.getAllByRole("tab", { name: /Remote V1 shell/ })).toHaveLength(1);
  expect(ipc.invoke).not.toHaveBeenCalledWith("local-terminal:create", expect.anything());
});

it("opens a named SSH Space shell from the upper tree and reuses the exact tab", async () => {
  machines = [machine];
  render(<FirstRunGate />);
  const app = within(await studio());
  await status(2);
  act(() => terminalListener?.({ terminals: [
    { ...existingTerminal, createdAtMs: 1712345678900, foreground: { name: "zsh" },
      space: { id: "ws_local", name: "Local work" }, tab: { id: "tab_start", name: "Local scratch" } },
    { ...terminal("linux-fixture/t7", "Home"), terminalName: undefined, createdAtMs: 1712345678910, foreground: { name: "bash" },
      space: { id: "ws_release", name: "Release Ops" }, tab: { id: "tab_deploy", name: "Deploy shell" } },
  ] }));

  const tree = scopes();
  expect(tree.queryByRole("button", { name: "Release Ops", exact: true })).toBeNull();
  fireEvent.click(tree.getByRole("button", { name: "Expand linux-fixture" }));
  const space = tree.getByRole("button", { name: "Release Ops", exact: true });
  fireEvent.click(space);
  expect(space).toHaveAttribute("aria-pressed", "true");
  expect(app.queryByText(/^Terminal session /)).toBeNull();
  act(() => space.focus());
  fireEvent.keyDown(space, { key: "ArrowRight" });
  const shell = tree.getByRole("button", { name: "Deploy shell", exact: true });
  expect(shell).toHaveAttribute("title", "linux-fixture/t7");
  fireEvent.keyDown(space, { key: "ArrowRight" });
  expect(shell).toHaveFocus();
  fireEvent.click(shell);
  const remotePane = await app.findByText("Terminal session local:linux-fixture/t7");
  expect(remotePane).toHaveAttribute("data-focused", "true");
  expect(app.queryByText("Terminal session local:t7")).toBeNull();

  fireEvent.click(tree.getByRole("button", { name: "Expand This computer" }));
  const localSpace = tree.getByRole("button", { name: "Local work", exact: true });
  fireEvent.keyDown(localSpace, { key: "ArrowRight" });
  fireEvent.click(tree.getByRole("button", { name: "Local scratch", exact: true }));
  expect(await app.findByText("Terminal session local:t7")).toHaveAttribute("data-focused", "true");
  fireEvent.click(shell);
  expect(app.getByText("Terminal session local:linux-fixture/t7")).toBe(remotePane);
  expect(remotePane).toHaveAttribute("data-focused", "true");
  expect(ipc.invoke).not.toHaveBeenCalledWith("local-terminal:create", expect.anything());
});

it("groups local and SSH facts in the sidebar and reopens the exact prefixed child", async () => {
  machines = [machine];
  render(<FirstRunGate />);
  await status(2);
  const now = Date.now();
  act(() => terminalListener?.({ terminals: [
    { ...existingTerminal, foreground: { name: "zsh" } },
    { ...terminal("t8", "Local worker"), parent: "t7", foreground: { name: "pi", agent: "pi" }, status: null },
    { ...terminal("linux-fixture/t7", "SSH agent"), foreground: { name: "codex", agent: "codex" }, status: "working", statusAt: now, turn: 1 },
    { ...terminal("linux-fixture/t8", "SSH worker"), parent: "linux-fixture/t7", foreground: { name: "claude", agent: "claude" } },
    { ...terminal("linux-fixture/t9", "SSH shell"), parent: "t7", foreground: { name: "bash" } },
    { ...terminal("linux-fixture/t10", "Separate SSH agent"), parent: "t7", foreground: { name: "pi", agent: "pi" } },
  ] }));

  const sessions = within(screen.getByRole("tree", { name: "Sessions" }));
  expect(sessions.queryByRole("treeitem", { name: /^Existing local terminal/ })).toBeNull();
  const localWorker = sessions.getByRole("treeitem", { name: /^Local worker/ });
  expect(localWorker).toHaveAttribute("aria-level", "1");
  expect(within(localWorker).getByRole("img", { name: "Pi", exact: true })).toBeVisible();
  const ssh = scopes().getByRole("button", { name: "linux-fixture", exact: true });
  fireEvent.click(ssh);
  expect(ssh).toHaveAttribute("aria-pressed", "true");
  expect(localWorker).not.toBeInTheDocument();

  const parent = sessions.getByRole("treeitem", { name: /^SSH agent, codex/ });
  const child = sessions.getByRole("treeitem", { name: /^SSH worker, claude/ });
  const separate = sessions.getByRole("treeitem", { name: /^Separate SSH agent, pi/ });
  expect(sessions.queryByRole("treeitem", { name: /^SSH shell/ })).toBeNull();
  expandScope("linux-fixture");
  expandUnsorted("linux-fixture");
  const shell = terminalTab("SSH shell");
  expect(shell).toHaveAttribute("title", "linux-fixture/t9");
  expect(within(parent).getByRole("img", { name: "Codex", exact: true })).toBeVisible();
  expect(parent.querySelector('[data-status="working"]')).not.toBeNull();
  expect(Number(child.getAttribute("aria-level"))).toBe(Number(parent.getAttribute("aria-level")) + 1);
  expect(separate).toHaveAttribute("aria-level", parent.getAttribute("aria-level"));

  fireEvent.click(child);
  const pane = await screen.findByText("Terminal session local:linux-fixture/t8");
  const tab = screen.getByRole("tab", { name: /SSH worker/ });
  expect(child).toHaveAttribute("aria-selected", "true");
  expect(tab).toHaveAttribute("aria-selected", "true");
  fireEvent.click(shell);
  expect(await screen.findByText("Terminal session local:linux-fixture/t9")).toHaveAttribute("data-focused", "true");
  fireEvent.click(child);
  expect(screen.getByText("Terminal session local:linux-fixture/t8")).toBe(pane);
  expect(tab).toHaveAttribute("aria-selected", "true");
  expect(pane).toHaveAttribute("data-focused", "true");
  expect(screen.queryByText("Terminal session local:t8")).not.toBeInTheDocument();
  expect(ipc.invoke).not.toHaveBeenCalledWith("local-terminal:create", expect.anything());
});

it("creates a terminal on the selected SSH computer and attaches the address returned by the core", async () => {
  machines = [machine];
  createdTerminal = terminal("linux-fixture/t21", "New remote shell");
  render(<FirstRunGate />);
  await status(2);
  fireEvent.click(scopes().getByRole("button", { name: "linux-fixture", exact: true }));
  const rail = within(screen.getByRole("navigation", { name: "Studio" }));
  await act(async () => { fireEvent.click(rail.getByRole("button", { name: "Terminal", exact: true })); });
  expect(ipc.invoke).toHaveBeenCalledWith("local-terminal:create", { cols: 100, rows: 30, machine: "linux-fixture" });
  act(() => terminalListener?.({ terminals: [existingTerminal, createdTerminal] }));
  expect(screen.getByRole("tab", { name: /New remote shell/ })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByText("Terminal session local:linux-fixture/t21")).toHaveAttribute("data-focused", "true");
});

it("starts a terminal directly on the signed-out SSH scope without changing All", async () => {
  machines = [machine];
  createdTerminal = terminal("linux-fixture/t21", "Direct remote shell");
  render(<FirstRunGate />);
  await status(2);
  await act(async () => { fireEvent.click(scopes().getByRole("button", { name: "New terminal on linux-fixture" })); });
  expect(scopes().getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(ipc.invoke).toHaveBeenCalledWith("local-terminal:create", { cols: 100, rows: 30, machine: "linux-fixture" });
  act(() => terminalListener?.({ terminals: [existingTerminal, createdTerminal] }));
  expect(screen.getByText("Terminal session local:linux-fixture/t21")).toHaveAttribute("data-focused", "true");
});

async function openSignedOutSshSplit() {
  machines = [machine];
  const space = { id: "build-space", name: "Build workspace" };
  const origin = { ...terminal("linux-fixture/t7", "Build shell"), space };
  createdTerminal = { ...terminal("linux-fixture/t8", "Build helper"), space };
  render(<FirstRunGate />);
  await status(2);
  act(() => terminalListener?.({ terminals: [existingTerminal, origin] }));
  expandScope("linux-fixture");
  expandScope("Build workspace");
  fireEvent.click(terminalTab("Build shell"));
  const source = await screen.findByText("Terminal session local:linux-fixture/t7");
  const tabs = within(screen.getByRole("tablist", { name: "Open terminals" }));
  expect(tabs.getByRole("tab", { name: /Build shell/ })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("status", { name: "Space Build workspace on linux-fixture" })).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Split down pane Build shell" })); });
  expect(ipc.invoke).toHaveBeenCalledWith("local-terminal:create", { cols: 100, rows: 30, machine: "linux-fixture" });
  act(() => terminalListener?.({ terminals: [existingTerminal, origin, createdTerminal] }));

  const split = await screen.findByText("Terminal session local:linux-fixture/t8");
  expect(split).toHaveAttribute("data-focused", "true");
  expect(tabs.getAllByRole("tab")).toHaveLength(1);
  return { tabs, source, split };
}

it("keeps a signed-out SSH split in its verified space and reopens its existing pane by address", async () => {
  const { tabs, source, split } = await openSignedOutSshSplit();
  fireEvent.click(screen.getByRole("button", { name: "Move Build shell" }));
  expect(source).toHaveAttribute("data-focused", "true");
  fireEvent.click(terminalTab("Build helper"));
  expect(screen.getByText("Terminal session local:linux-fixture/t8")).toBe(split);
  expect(split).toHaveAttribute("data-focused", "true");
  expect(tabs.getAllByRole("tab")).toHaveLength(1);
  expect(ipc.invoke.mock.calls.filter(([channel]) => channel === "local-terminal:create")).toHaveLength(1);
});

it("reattaches a hidden signed-out SSH origin in the same split tab", async () => {
  const { tabs, source, split } = await openSignedOutSshSplit();
  fireEvent.click(screen.getByRole("button", { name: "Move Build shell" }));
  shortcutDown("tabs.close");
  expect(source).not.toBeInTheDocument();
  expect(split).toBeVisible();
  fireEvent.click(terminalTab("Build shell"));
  const reopened = await screen.findByText("Terminal session local:linux-fixture/t7");
  expect(reopened).toHaveAttribute("data-focused", "true");
  expect(screen.getByText("Terminal session local:linux-fixture/t8")).toBe(split);
  expect(tabs.getAllByRole("tab")).toHaveLength(1);
  expect(ipc.invoke.mock.calls.filter(([channel]) => channel === "local-terminal:create")).toHaveLength(1);
});

it("keeps a signed-out SSH sibling mounted when the original address leaves inventory", async () => {
  const { tabs, split } = await openSignedOutSshSplit();
  act(() => terminalListener?.({ terminals: [existingTerminal, createdTerminal] }));
  expect(split).toBeVisible();
  expect(tabs.getByRole("tab", { name: /Build helper/ })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(terminalTab("Build helper"));
  expect(screen.getByText("Terminal session local:linux-fixture/t8")).toBe(split);
  expect(split).toHaveAttribute("data-focused", "true");
});

it.each(["Studio", "Welcome"])("focuses the exact SSH login terminal after recovery from %s", async (entry) => {
  allowAdd = false;
  if (entry === "Welcome") savedFirstRun = DEFAULT_FIRST_RUN_STATE;
  render(<FirstRunGate />);
  if (entry === "Studio") {
    const signedOut = within(await studio());
    fireEvent.click(signedOut.getByText("New terminal", { selector: "button", exact: true }));
    expect(await signedOut.findByRole("tab", { name: /Existing local terminal/ })).toHaveAttribute("aria-selected", "true");
  }
  const addSshName = entry === "Studio" ? "Add a computer" : /^Add an SSH server/;
  fireEvent.click(await screen.findByRole("button", { name: addSshName }));
  const element = await dialog();
  const form = within(element);
  if (entry === "Studio") {
    fireEvent.click(await form.findByRole("button", { name: "Add Linux fixture" }));
    expect(await form.findByRole("alert")).toHaveTextContent("Couldn't reach it over ssh");
  }
  fireEvent.change(form.getByRole("textbox", { name: "ssh address" }), { target: { value: sshUserTarget } });
  if (entry === "Welcome") fireEvent.change(form.getByRole("textbox", { name: "Port", hidden: true }), { target: { value: "2222" } });
  fireEvent.click(form.getByRole("button", { name: "Add", exact: true }));
  expect(await form.findByRole("alert")).toHaveTextContent("Couldn't reach it over ssh");
  fireEvent.click(form.getByRole("button", { name: "Open in terminal" }));
  await waitFor(() => expect(element).not.toBeInTheDocument());
  const ssh = entry === "Studio" ? { tailscaleSsh: true } : { port: 2222 };
  expect(ipc.invoke).toHaveBeenCalledWith("local-terminal:ssh-login", { target: sshUserTarget, ssh, cols: 100, rows: 30 });
  expect(await studio()).toBeVisible();
  act(() => { terminalListener?.({ terminals: [existingTerminal, sshTerminal] }); });
  expect(await screen.findByRole("tab", { name: /SSH fixture login/ })).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByText("Terminal session local:t19")).toHaveAttribute("data-focused", "true");
  expect(screen.queryByRole("dialog", { name: "Sign in to Matrix" })).not.toBeInTheDocument();
});

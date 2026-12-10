// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCollaborationDirectApi } from "../../packages/ui/src/collaboration/direct-api";
import { CLIENT_ORIGIN, PLATFORM, actorId, fakeDirectWorld, organizationId, runtimeId, scopeId } from "../helpers/collaboration-direct-world";
import { ShellSharedTerminal } from "../../shell/src/components/terminal/ShellSharedTerminal";
import { DesktopSharedTerminal } from "../../desktop/src/renderer/src/features/terminal/DesktopSharedTerminal";

const setup = vi.hoisted(() => ({
  api: null as ReturnType<typeof createCollaborationDirectApi> | null,
  receiveInput: null as ((data: string) => void) | null,
  appearance: null as Record<string, unknown> | null,
  themeId: "light",
  themeListeners: new Set<() => void>(),
  resize: vi.fn(),
}));

vi.mock("../../shell/src/hooks/useBrowserOrigin", () => ({ useBrowserOrigin: () => "https://app.matrix-os.com" }));
vi.mock("../../shell/src/lib/shell-auth-identity", () => ({ useShellAuthIdentity: () => ({ isLoaded: true, userId: "user_member" }) }));
vi.mock("../../shell/src/lib/collaboration-organization-state", () => ({ useCollaborationOrganization: () => ({ status: "selected" }) }));
vi.mock("../../shell/src/lib/collaboration", () => ({ createShellCollaborationApi: () => setup.api, releaseShellCollaborationApi: vi.fn() }));
vi.mock("../../shell/src/hooks/useTheme", () => ({ useTheme: () => ({ colors: {}, fonts: {} }) }));
const observeAppearance = vi.hoisted(() => ({
  subscribe(listener: () => void) {
    setup.themeListeners.add(listener);
    return () => { setup.themeListeners.delete(listener); };
  },
  snapshot: () => setup.themeId,
}));
vi.mock("../../shell/src/stores/terminal-settings", async () => {
  const { useSyncExternalStore } = await import("react");
  return { useTerminalSettings: (select: (state: unknown) => unknown) =>
    select({ themeId: useSyncExternalStore(observeAppearance.subscribe, observeAppearance.snapshot), fontSize: 17, fontFamily: "Fira Code" }) };
});
vi.mock("../../desktop/src/renderer/src/stores/terminal-appearance", async () => {
  const { useSyncExternalStore } = await import("react");
  return { useTerminalAppearance: (select: (state: unknown) => unknown) =>
    select({ themeId: useSyncExternalStore(observeAppearance.subscribe, observeAppearance.snapshot) }) };
});
vi.mock("../../desktop/src/renderer/src/lib/collaboration", () => ({ createDesktopCollaborationApi: () => setup.api, releaseDesktopCollaborationApi: vi.fn() }));
vi.mock("../../desktop/src/renderer/src/stores/connection", () => ({
  useConnection: (select: (state: { userId: string; platformHost: string }) => unknown) =>
    select({ userId: "user_member", platformHost: "https://app.matrix-os.com" }),
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options: Record<string, unknown>;
    element: HTMLElement | null = null;
    constructor(options: Record<string, unknown>) { this.options = options; setup.appearance = options; }
    open(element: HTMLElement) { this.element = element; }
    write(data: string) { if (this.element) this.element.textContent += data; }
    reset() { if (this.element) this.element.textContent = ""; }
    resize = setup.resize;
    onData(handler: (data: string) => void) {
      setup.receiveInput = handler;
      return { dispose() { setup.receiveInput = null; } };
    }
    dispose() { this.reset(); }
  },
}));

afterEach(() => {
  cleanup();
  setup.api?.direct.close();
  setup.api = null;
  setup.appearance = null;
  setup.themeId = "light";
  setup.resize.mockClear();
});

const incarnation = `terminal-${"a".repeat(32)}`;
const terminal = { id: "terminal-1", scopeId, incarnation, executionGeneration: "1", status: "active",
  createdBy: { actorId: "user_owner", displayName: "Owner" }, createdAt: "2026-09-21T10:00:00.000Z" };
const frame = { version: 1, scopeId, resourceId: "terminal-1", incarnation, authorityGeneration: "3" };

function fixture(role: "viewer" | "owner" | "editor") {
  const world = fakeDirectWorld();
  const ownerId = role === "owner" ? actorId : "user_owner";
  world.home.teamTerminal = { scopeId, incarnation, terminalName: "Release terminal", owner: { actorId: ownerId, displayName: "Owner" },
    role, status: "active", inputMode: "shared", size: { cols: 101, rows: 27 } };
  setup.api = createCollaborationDirectApi({ platformBaseUrl: PLATFORM, clientOrigin: CLIENT_ORIGIN,
    fetchImpl: world.fetchImpl as typeof fetch, webSocketFactory: world.webSocketFactory, now: world.now });
  return { world, target: { scopeId, ownerId, runtimeId, organizationId, incarnation } };
}

async function attach(world: ReturnType<typeof fakeDirectWorld>) {
  await waitFor(() => expect(world.sockets).toHaveLength(1));
  const socket = world.sockets[0]!;
  Object.assign(socket, { readyState: 1 });
  socket.onopen?.();
  await waitFor(() => expect(socket.sent.map(String).some((value) => JSON.parse(value).type === "handshake")).toBe(true));
  act(() => socket.onmessage?.({ data: JSON.stringify({ ...frame, type: "terminal.ready", sequence: "0", connectionId: "connection_1", terminal }) }));
  return {
    socket,
    actions: () => socket.sent.map((value) => JSON.parse(value)),
    output: (data: string) => act(() => socket.onmessage?.({ data: JSON.stringify({ ...frame, type: "terminal.output", sequence: "1", data }) })),
    presence: (role: "viewer" | "owner" | "editor", inputMode: "owner" | "shared") => act(() => socket.onmessage?.({ data: JSON.stringify({
      version: 1, type: "terminal.presence", scopeId, incarnation, inputMode,
      participants: [
        { actorId, displayName: "Member", role, connections: 1 },
        { actorId: "user_riley", displayName: "Riley Hart", role: "editor", connections: 1 },
        { actorId: "user_sam", displayName: "Sam Ortiz", role: "viewer", connections: 1 },
      ],
      marks: [{ actorId, at: "2026-09-21T10:00:00.000Z", outputSeq: "1", bytes: 1, enter: true }],
    }) })),
  };
}

describe.each([["Web", ShellSharedTerminal], ["Electron", DesktopSharedTerminal]] as const)("mounted %s Team terminal", (_host, Host) => {
  it("labels an offline computer only when the owner route reports it and rebinds on retry", async () => {
    const { world, target } = fixture("viewer");
    world.platform.offlineScopes.add(scopeId);
    render(<Host scopeId={scopeId} team={target} />);
    expect(await screen.findByText("The owner’s computer is offline.")).toBeTruthy();
    expect(world.sockets).toHaveLength(0);
    world.platform.offlineScopes.delete(scopeId);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    const { actions } = await attach(world);
    expect(actions()).toContainEqual(expect.objectContaining({ type: "presence_subscribe", incarnation }));
    expect(actions().map((action) => action.type)).toEqual(["handshake", "presence_subscribe"]);
    expect(screen.queryByText("The owner’s computer is offline.")).toBe(null);
  });

  it("offers Retry when the terminal is unreachable without declaring its computer offline", async () => {
    const { world, target } = fixture("viewer");
    world.home.offline = true;
    render(<Host scopeId={scopeId} team={target} />);
    expect(await screen.findByText("Can’t reach this shared terminal.")).toBeTruthy();
    expect(screen.queryByText("The owner’s computer is offline.")).toBe(null);
    expect(world.sockets).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("uses the viewer's terminal appearance and keeps its attachment while changing the look", async () => {
    const { world, target } = fixture("viewer");
    const props = { scopeId, team: target };
    render(<Host {...props} />);
    await attach(world);
    const appearance = setup.appearance;
    expect(appearance?.theme).toMatchObject({ background: "#FBF1C7" });
    expect(appearance).toMatchObject({ fontFamily: expect.stringContaining(_host === "Web" ? "Fira Code" : "JetBrains Mono"),
      fontSize: _host === "Web" ? 17 : 13 });
    act(() => {
      setup.themeId = "dark";
      for (const listener of setup.themeListeners) listener();
    });
    expect(setup.appearance).toBe(appearance);
    expect(appearance?.theme).toMatchObject({ background: "#0C0C0C" });
    expect(world.sockets).toHaveLength(1);
  });

  it("keeps a Viewer on the owner's grid and clears the output on a close-only denial", async () => {
    const { world, target } = fixture("viewer");
    const onIncarnation = vi.fn();
    render(<Host scopeId={scopeId} team={{ ...target, incarnation: undefined }} onIncarnation={onIncarnation} />);
    expect(await screen.findByText("Release terminal")).toBeTruthy();
    const { socket, actions, output } = await attach(world);
    expect(onIncarnation).toHaveBeenCalledExactlyOnceWith(incarnation);
    expect(setup.resize).toHaveBeenCalledWith(101, 27);
    expect(actions()).toContainEqual(expect.objectContaining({ type: "presence_subscribe", incarnation }));
    const controls = screen.getByRole("region", { name: "Terminal input control" });
    expect(within(controls).getByText("Read only")).toBeTruthy();
    expect(within(controls).getByRole("textbox", { name: "Input is off for viewers" })).toHaveProperty("disabled", true);
    expect(within(controls).getByText("Typing, paste, resize and stop are blocked for viewers.")).toBeTruthy();
    output("retained pane output");
    expect(screen.getByText("retained pane output")).toBeTruthy();
    act(() => setup.receiveInput?.("disallowed"));
    expect(screen.queryByRole("button", { name: /control|paste|stop/i })).toBe(null);
    expect(actions().map((action) => action.type)).toEqual(["handshake", "presence_subscribe"]);
    act(() => (socket.onclose as ((event: CloseEvent) => void) | null)?.({ code: 1008 } as CloseEvent));
    expect((await screen.findByRole("alert")).textContent).toContain("Shared terminal unavailable");
    expect(screen.queryByText("retained pane output")).toBe(null);
  });

  it("takes control and hands it back for the exact owner's live incarnation", async () => {
    const { world, target } = fixture("owner");
    render(<Host scopeId={scopeId} team={target} />);
    const { actions, presence } = await attach(world);
    presence("owner", "shared");
    expect(await screen.findByText("Member pressed Enter")).toBeTruthy();
    expect(screen.getByText("For attribution, Matrix keeps no keystrokes, only who and when.")).toBeTruthy();
    expect(screen.getByText(/Shared input: you and editors can type/)).toBeTruthy();
    expect(screen.getByText("3 here")).toBeTruthy();
    const roster = screen.getByRole("list", { name: "People in this terminal" });
    expect(within(roster).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      expect.stringContaining("Member (you)Owner"), expect.stringContaining("Riley HartEditor"), expect.stringContaining("Sam OrtizViewer"),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "People" }));
    expect(await screen.findByRole("dialog", { name: "People in this terminal" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog", { name: "People in this terminal" }), { key: "Escape" });
    fireEvent.click(await screen.findByRole("button", { name: "Take control" }));
    const control = await screen.findByRole("region", { name: "Terminal input control" });
    expect(within(control).getByText("You have control. Editors are paused.")).toBeTruthy();
    expect(within(control).getByRole("button", { name: "Hand back" })).toBeTruthy();
    expect(within(control).getByText("Hand back resumes shared input for every editor.")).toBeTruthy();
    expect(screen.getByText("Member pressed Enter")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Hand back" }));
    await screen.findByRole("button", { name: "Take control" });
    const writes = world.home.requests.filter((entry) => entry.method === "POST" && entry.url.endsWith("/terminal/actions"));
    expect(writes.map((entry) => JSON.parse(entry.body))).toEqual([
      expect.objectContaining({ type: "input_mode", mode: "owner", incarnation }),
      expect.objectContaining({ type: "input_mode", mode: "shared", incarnation }),
    ]);
    act(() => setup.receiveInput?.("owner input"));
    expect(actions()).toContainEqual(expect.objectContaining({ type: "input_shared", incarnation, data: "owner input" }));
  });

  it("refuses a restored tab when its saved incarnation differs from the current projection", async () => {
    const { world, target } = fixture("viewer");
    render(<Host scopeId={scopeId} team={{ ...target, incarnation: `terminal-${"b".repeat(32)}` }} />);
    expect(await screen.findByText("Shared terminal unavailable.")).toBeTruthy();
    expect(world.sockets).toHaveLength(0);
    expect(screen.queryByText("Release terminal")).toBe(null);
  });

  it("sends a paused Editor's signed request without turning input back on", async () => {
    const { world, target } = fixture("editor");
    Object.assign(world.home.teamTerminal!, { controlRequests: true, inputMode: "owner" });
    render(<Host scopeId={scopeId} team={target} />);
    const { presence, actions } = await attach(world);
    presence("editor", "owner");
    fireEvent.click(await screen.findByRole("button", { name: "Ask for control" }));
    expect(await screen.findByText("Request sent.")).toBeTruthy();
    expect(screen.getByText("Asking grants nothing by itself. Owner decides.")).toBeTruthy();
    const write = world.home.requests.find((item) => item.method === "POST" && item.url.endsWith("/terminal/actions"));
    expect(JSON.parse(write!.body)).toEqual({ type: "request_control", incarnation, clientRequestId: expect.any(String) });
    expect(world.home.requests.some((item) => new URL(item.url).searchParams.get("control") === "requests")).toBe(true);
    act(() => setup.receiveInput?.("still paused"));
    expect(actions().map((action) => action.type)).toEqual(["handshake", "presence_subscribe"]);
    presence("viewer", "owner");
    expect(screen.queryByRole("button", { name: "Ask for control" })).toBe(null);
  });
});

it("types and pastes as an Editor only while live presence admits shared input", async () => {
  const { world, target } = fixture("editor");
  render(<ShellSharedTerminal scopeId={scopeId} team={target} />);
  const { actions, presence, output, socket } = await attach(world);
  act(() => setup.receiveInput?.("without presence"));
  presence("editor", "shared");
  act(() => setup.receiveInput?.("editor input"));
  fireEvent.paste(screen.getByLabelText("Shared terminal output"), { clipboardData: { getData: () => "editor paste" } });
  presence("editor", "owner");
  expect(within(screen.getByRole("region", { name: "Terminal input control" })).getByText("Owner has control. Your typing is paused.")).toBeTruthy();
  act(() => setup.receiveInput?.("paused input"));
  presence("viewer", "shared");
  expect(within(screen.getByRole("region", { name: "Terminal input control" })).getByText("Read only")).toBeTruthy();
  act(() => setup.receiveInput?.("downgraded input"));
  output("shared screen");
  expect(actions().map((action) => action.type)).toEqual(["handshake", "presence_subscribe", "input_shared", "paste_shared"]);
  expect(actions().slice(2)).toEqual([
    expect.objectContaining({ type: "input_shared", data: "editor input", incarnation, connectionId: "connection_1" }),
    expect.objectContaining({ type: "paste_shared", data: "editor paste", incarnation, connectionId: "connection_1" }),
  ]);
  expect(screen.getByText("shared screen")).toBeTruthy();
  act(() => socket.onmessage?.({ data: JSON.stringify({ ...frame, type: "terminal.unavailable", code: "revoked" }) }));
  expect(await screen.findByText("Access to this terminal was removed.")).toBeTruthy();
  expect(screen.queryByText("shared screen")).toBe(null);
});

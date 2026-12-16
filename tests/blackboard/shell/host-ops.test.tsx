// @vitest-environment jsdom
// Spec 2797 → Actions (D6): host ops from block events run in the shell, the
// same on Web Desktop and Electron Desktop. Faults caught: a host op sent to
// the gateway's actions route; `view.open` reaching a view outside the
// owner's space, or `view.back` losing where the owner came from; `state.set`
// writing unchecked keys or values, or not saving into the view; a toast that
// is not drawn by the host, never leaves, or carries unbounded text; a
// template that fills from the wrong scope.
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BlackboardView, Space } from "@matrix-os/contracts/blackboard";
import { BlackboardSurface } from "../../../shell/src/blackboard/BlackboardSurface";
import { useBlackboardAvailability } from "../../../shell/src/blackboard/availability";
import { hostOpFor, MAX_STATE_KEYS, stateSetOps } from "../../../shell/src/blackboard/host/host-ops";
import { MAX_BACK_STEPS, useOpenView } from "../../../shell/src/blackboard/host/open-view";
import { TOAST_MS, useHostOps, VIEW_NOT_IN_SPACE } from "../../../shell/src/blackboard/host/useHostOps";
import { useDesktopMode } from "../../../shell/src/stores/desktop-mode";
import { ElectronBlackboard } from "../../../desktop/src/renderer/src/blackboard/ElectronBlackboard";
import { useNativeDesktopMode } from "../../../desktop/src/renderer/src/stores/native-desktop-mode";
import type { ApiClient } from "../../../desktop/src/renderer/src/lib/api";
import { FakeSocket, OTHER_VIEW_ID, respond, VIEW_ID } from "./realtime-fakes";

const sonner = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast: sonner, Toaster: () => null }));
vi.mock("../../../shell/src/components/Settings", () => ({ Settings: () => null }));
vi.mock("../../../shell/src/lib/websocket-auth", () => ({
  buildAuthenticatedWebSocketUrl: async () => "ws://gateway/ws/blackboard?token=t",
}));
vi.mock("../../../desktop/src/renderer/src/features/settings/SettingsView", () => ({ default: () => null }));

const ELSEWHERE_ID = "view_01JF9M4TCCCCCCCCCCCCCCCCCC";

function homeView(): BlackboardView {
  return {
    id: VIEW_ID,
    kind: "app",
    name: "Money",
    sources: {},
    root: {
      id: "n_root",
      type: "layout.stack",
      children: [
        { id: "n_go", type: "button", props: { label: "Open details" }, actions: { press: { op: "view.open", input: { view: OTHER_VIEW_ID } } } },
        { id: "n_away", type: "button", props: { label: "Open elsewhere" }, actions: { press: { op: "view.open", input: { view: ELSEWHERE_ID } } } },
        { id: "n_food", type: "chip", props: { label: "Food" }, actions: { press: { op: "state.set", input: { category: "Food", picked: "{{ selected }}" } } } },
        { id: "n_say", type: "button", props: { label: "Say saved" }, actions: { press: { op: "toast", input: { message: "Saved {{ state.category }}" } } } },
      ],
    },
  };
}

function detailView(): BlackboardView {
  return {
    id: OTHER_VIEW_ID,
    kind: "app",
    name: "Details",
    sources: {},
    root: { id: "n_root", type: "layout.stack", children: [{ id: "n_back", type: "button", props: { label: "Back" }, actions: { press: { op: "view.back" } } }] },
  };
}

describe("filling and checking a host op", () => {
  const view = (actions: BlackboardView["root"]["actions"], state?: Record<string, unknown>): BlackboardView => ({
    id: VIEW_ID, kind: "app", name: "Test", sources: {}, ...(state ? { state } : {}),
    root: { id: "n_root", type: "layout.stack", children: [{ id: "n_x", type: "list", actions }] },
  });

  it("fills templates from the event's fields, its row, and the view's state", () => {
    const filled = hostOpFor(view({ rowSelect: { op: "state.set", input: { id: "{{ row.id }}", month: "{{ state.month }}", label: "{{ row.title }} in {{ state.month }}" } } }, { month: "2026-12" }), "n_x", "rowSelect", { row: { id: "e1", title: "Lunch" } });
    expect(filled).toEqual({ op: "state.set", input: { id: "e1", month: "2026-12", label: "Lunch in 2026-12" } });
    expect(hostOpFor(view({ rowSelect: { op: "state.set", input: { chat: "{{ id }}" } } }), "n_x", "rowSelect", { id: "chat_b" })).toEqual({ op: "state.set", input: { chat: "chat_b" } });
  });

  it("leaves App OS actions, and nodes without an action, to the gateway path", () => {
    expect(hostOpFor(view({ rowSelect: { op: "db.delete", input: { app: "money", table: "expenses", id: "{{ row.id }}" } } }), "n_x", "rowSelect", {})).toBeUndefined();
    expect(hostOpFor(view({}), "n_x", "rowSelect", {})).toBeUndefined();
    expect(hostOpFor(view({}), "n_missing", "rowSelect", {})).toBeUndefined();
  });

  it.each([
    ["view.open naming something that is not a view", { op: "view.open", input: { agent: "sess_1" } }],
    ["view.open with a made-up view id", { op: "view.open", input: { view: "../settings" } }],
    ["view.back with input", { op: "view.back", input: { to: "home" } }],
    ["state.set with nothing", { op: "state.set", input: {} }],
    ["state.set with a key that could escape the state path", { op: "state.set", input: { "a/b": 1 } }],
    ["state.set with a nested value", { op: "state.set", input: { filter: { deep: true } } }],
    ["state.set with too many keys", { op: "state.set", input: Object.fromEntries(Array.from({ length: MAX_STATE_KEYS + 1 }, (_, index) => [`k${index}`, index])) }],
    ["state.set with a long value", { op: "state.set", input: { note: "x".repeat(1_001) } }],
    ["toast with no words", { op: "toast", input: { message: "  " } }],
    ["toast with a long message", { op: "toast", input: { message: "x".repeat(121) } }],
    ["toast with a line break", { op: "toast", input: { message: "Saved\nSign in again" } }],
    ["toast with an unknown tone", { op: "toast", input: { message: "Saved", tone: "trusted" } }],
  ])("refuses %s", (_name, action) => {
    expect(hostOpFor(view({ rowSelect: action as never }), "n_x", "rowSelect", {})).toBeNull();
  });

  it("writes only the state keys that change, creating the state when the view has none", () => {
    expect(stateSetOps(view({}), { chat: "chat_b" })).toEqual([{ op: "add", path: "/state", value: { chat: "chat_b" } }]);
    expect(stateSetOps(view({}, { chat: "chat_a", month: "2026-12" }), { chat: "chat_b", month: "2026-12" })).toEqual([{ op: "add", path: "/state/chat", value: "chat_b" }]);
  });
});

describe("the open view's back steps", () => {
  beforeEach(() => useOpenView.setState({ opened: null, trail: [] }));

  it("goes back one view at a time, then home, and Home leaves them all", () => {
    const open = useOpenView.getState();
    open.open(OTHER_VIEW_ID);
    open.open(ELSEWHERE_ID);
    open.open(ELSEWHERE_ID);
    useOpenView.getState().back();
    expect(useOpenView.getState().opened).toEqual({ viewId: OTHER_VIEW_ID });
    useOpenView.getState().back();
    expect(useOpenView.getState().opened).toBeNull();
    useOpenView.getState().back();
    expect(useOpenView.getState().opened).toBeNull();
    open.open(OTHER_VIEW_ID);
    open.open(ELSEWHERE_ID, "chats");
    useOpenView.getState().home();
    expect(useOpenView.getState()).toMatchObject({ opened: null, trail: [] });
  });

  it("keeps a bounded number of steps", () => {
    for (let index = 0; index < MAX_BACK_STEPS + 10; index += 1) useOpenView.getState().open(index % 2 ? OTHER_VIEW_ID : ELSEWHERE_ID);
    expect(useOpenView.getState().trail).toHaveLength(MAX_BACK_STEPS);
  });
});

describe("running host ops", () => {
  const space = { home: VIEW_ID, views: [VIEW_ID, OTHER_VIEW_ID] } as unknown as Space;

  beforeEach(() => useOpenView.setState({ opened: null, trail: [] }));
  afterEach(() => vi.useRealTimers());

  it("draws a toast for a few seconds", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useHostOps(space, { edit: vi.fn(() => true) }));
    act(() => result.current.run({ op: "toast", input: { message: "Saved" } }, homeView()));
    expect(result.current.toast).toEqual({ message: "Saved" });
    act(() => vi.advanceTimersByTime(TOAST_MS));
    expect(result.current.toast).toBeNull();
  });

  it("opens only views of the owner's space, and saves state as an owner edit", () => {
    const edit = vi.fn(() => true);
    const { result } = renderHook(() => useHostOps(space, { edit }));
    act(() => result.current.run({ op: "view.open", input: { view: ELSEWHERE_ID } }, homeView()));
    expect(useOpenView.getState().opened).toBeNull();
    expect(result.current.toast).toEqual({ message: VIEW_NOT_IN_SPACE, tone: "failed" });
    act(() => result.current.run({ op: "view.open", input: { view: OTHER_VIEW_ID } }, homeView()));
    expect(useOpenView.getState().opened).toEqual({ viewId: OTHER_VIEW_ID });
    act(() => result.current.run({ op: "state.set", input: { category: "Food" } }, homeView()));
    expect(edit).toHaveBeenCalledWith([{ op: "add", path: "/state", value: { category: "Food" } }], "Changed what the view shows");
  });
});

interface Surface {
  name: string;
  setup(): void;
  board(): ReactNode;
  /** The toast as the surface's notification host shows it. */
  toastShown(message: string, failed?: boolean): Promise<void>;
}

const electronApi = { baseUrl: "http://gateway", get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } as unknown as ApiClient;

const surfaces: Surface[] = [
  {
    name: "Web Desktop",
    setup: () => {
      useBlackboardAvailability.setState({ available: true });
      useDesktopMode.setState({ mode: "blackboard", previousMode: null, _hydrated: true });
    },
    board: () => <BlackboardSurface gatewayUrl="http://gateway" />,
    toastShown: async (message, failed) => {
      const notice = (await screen.findByText(message)).closest("[role='status']");
      expect(notice?.getAttribute("data-tone")).toBe(failed ? "error" : "done");
    },
  },
  {
    name: "Electron Desktop",
    setup: () => {
      useNativeDesktopMode.setState(useNativeDesktopMode.getInitialState(), true);
      useNativeDesktopMode.getState().settleBlackboard(true);
    },
    board: () => <ElectronBlackboard api={electronApi} runtimeSlot="primary" sessionKey="owner|primary" />,
    toastShown: async (message, failed) => {
      await waitFor(() => expect(failed ? sonner.error : sonner.success).toHaveBeenCalledWith(message, expect.objectContaining({ id: "blackboard-toast" })));
    },
  },
];

describe.each(surfaces)("$name: host ops from blocks", (surface) => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let patches: Array<{ viewId: string; ops: unknown }>;

  beforeEach(() => {
    FakeSocket.reset();
    vi.stubGlobal("WebSocket", FakeSocket);
    window.operator = { invoke: vi.fn(async () => ({ ok: true })), on: vi.fn(() => () => undefined) } as unknown as typeof window.operator;
    useOpenView.setState({ opened: null, trail: [] });
    patches = [];
    for (const fn of Object.values(sonner)) fn.mockClear();
    surface.setup();
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const { pathname } = new URL(url);
      const method = init?.method ?? "GET";
      if (pathname === "/api/blackboard/space") return respond({ revision: 1, space: { home: VIEW_ID, views: [VIEW_ID, OTHER_VIEW_ID], theme: { preset: "night" }, composer: { rest: "bottom", voice: "tap", model: "auto" } } });
      if (pathname === "/api/blackboard/owner-blocks") return respond({ blocks: [] });
      if (pathname === `/api/blackboard/views/${VIEW_ID}` && method === "GET") return respond({ view: homeView(), revision: 1 });
      if (pathname === `/api/blackboard/views/${OTHER_VIEW_ID}` && method === "GET") return respond({ view: detailView(), revision: 1 });
      if (pathname.startsWith("/api/blackboard/views/") && method === "PATCH") {
        patches.push({ viewId: pathname.split("/")[4]!, ops: (JSON.parse(String(init!.body)) as { ops: unknown }).ops });
        return respond({ revision: 2 });
      }
      return respond({ error: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const show = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(<QueryClientProvider client={client}>{surface.board()}</QueryClientProvider>);
  };
  const actionCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/actions"));
  const viewReads = (id: string) => fetchMock.mock.calls.filter(([url, init]) => new URL(String(url)).pathname === `/api/blackboard/views/${id}` && ((init as RequestInit | undefined)?.method ?? "GET") === "GET");

  it("opens another view of the space and goes back, without the gateway's actions route", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Open details" }));
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(await screen.findByRole("button", { name: "Open details" })).toBeTruthy();
    expect(viewReads(OTHER_VIEW_ID).length).toBeGreaterThan(0);
    expect(useOpenView.getState().opened).toBeNull();
    expect(actionCalls()).toHaveLength(0);
  });

  it("does not open a view outside the space, and says so", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Open elsewhere" }));
    await surface.toastShown(VIEW_NOT_IN_SPACE, true);
    expect(viewReads(ELSEWHERE_ID)).toHaveLength(0);
    expect(actionCalls()).toHaveLength(0);
  });

  it("saves state.set into the view, and a toast reads it", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Food" }));
    fireEvent.click(screen.getByRole("button", { name: "Say saved" }));
    await surface.toastShown("Saved Food");
    await waitFor(() => expect(patches).toEqual([{ viewId: VIEW_ID, ops: [{ op: "add", path: "/state", value: { category: "Food", picked: true } }] }]), { timeout: 3000 });
    expect(actionCalls()).toHaveLength(0);
  });
});

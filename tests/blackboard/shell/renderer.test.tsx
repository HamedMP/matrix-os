// @vitest-environment jsdom
// Spec 2797 → C3 renderer (T074). Draft ops from a compose turn are drawn on a
// local copy only; the owner's own edits are optimistic and saved debounced
// with `baseRevision`. Faults caught: a failed turn leaving drafted blocks on
// the board or saving anything; a 409 replacing the owner's unsaved edit with
// the server copy; a save that settles after the owner moved to another view
// reopening or overwriting that view; each quick edit sent as its own write;
// a peer's patch dropped or applied twice; live source results not reaching
// the blocks bound to them.
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import { createViewDocument, shownView, type ViewDocument } from "../../../shell/src/blackboard/host/document";
import { useDesktopMode } from "../../../shell/src/stores/desktop-mode";
import { useBlackboardAvailability } from "../../../shell/src/blackboard/availability";
import { BlackboardSurface } from "../../../shell/src/blackboard/BlackboardSurface";
import { FakeSocket, OTHER_VIEW_ID, respond, sampleView, TURN_ID, VIEW_ID } from "./realtime-fakes";

vi.mock("../../../shell/src/components/Settings", () => ({ Settings: () => null }));
vi.mock("../../../shell/src/lib/websocket-auth", () => ({
  buildAuthenticatedWebSocketUrl: async () => "ws://gateway/ws/blackboard?token=t",
}));

const MOVE_DOWN = [
  { op: "remove" as const, path: "/root/children/1" },
  { op: "add" as const, path: "/root/children/2", value: { id: "n_first", type: "text", props: { text: "First" } } },
];

type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;

function router() {
  const routes = new Map<string, Handler>();
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handler = routes.get(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
    return handler ? handler(init) : respond({ error: "Not found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  const calls = (method: string, suffix: string) =>
    fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? "GET") === method && String(url).endsWith(suffix));
  return { routes, fetchMock, calls };
}

const ids = (view: BlackboardView | null) => view?.root.children?.map((child) => child.id);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("view document: optimistic edits and debounced saves", () => {
  let doc: ViewDocument;
  let net: ReturnType<typeof router>;

  beforeEach(async () => {
    net = router();
    net.routes.set(`GET /api/blackboard/views/${VIEW_ID}`, () => respond({ view: sampleView(), revision: 1 }));
    net.routes.set(`GET /api/blackboard/views/${OTHER_VIEW_ID}`, () => respond({ view: sampleView(OTHER_VIEW_ID, "Other"), revision: 5 }));
    net.routes.set(`PATCH /api/blackboard/views/${VIEW_ID}`, () => respond({ revision: 2 }));
    doc = createViewDocument({ gatewayUrl: "http://gateway", debounceMs: 500 });
    await doc.open(VIEW_ID);
    vi.useFakeTimers();
  });

  afterEach(() => doc.dispose());

  it("shows an edit at once and sends quick edits as one write with the base revision", async () => {
    expect(doc.edit(MOVE_DOWN, "Moved a block")).toBe(true);
    expect(ids(shownView(doc.store.getState()))).toEqual(["n_title", "n_second", "n_first"]);
    doc.edit([{ op: "replace", path: "/name", value: "Apps today" }], "Renamed");
    await vi.advanceTimersByTimeAsync(499);
    expect(net.calls("PATCH", VIEW_ID)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);

    const patches = net.calls("PATCH", VIEW_ID);
    expect(patches).toHaveLength(1);
    const sent = JSON.parse(String(patches[0]![1]!.body));
    expect(sent).toMatchObject({ baseRevision: 1, ops: [...MOVE_DOWN, { op: "replace", path: "/name", value: "Apps today" }] });
    expect(sent.mutationId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(patches[0]![1]!.signal).toBeInstanceOf(AbortSignal);
    const state = doc.store.getState();
    expect(state.revision).toBe(2);
    expect(state.local).toHaveLength(0);
    expect(ids(state.base)).toEqual(["n_title", "n_second", "n_first"]);
  });

  it("keeps the owner's edit visible through a conflict, on top of the newer server copy, and saves it again", async () => {
    const newer = sampleView(VIEW_ID, "Apps (from the other tab)");
    net.routes.set(`PATCH /api/blackboard/views/${VIEW_ID}`, (init) => {
      const { baseRevision } = JSON.parse(String(init?.body));
      return baseRevision === 1 ? respond({ error: "This view changed. Reload it and try again.", latestRevision: 3 }, 409) : respond({ revision: 4 });
    });
    net.routes.set(`GET /api/blackboard/views/${VIEW_ID}`, () => respond({ view: newer, revision: 3 }));

    doc.edit(MOVE_DOWN, "Moved a block");
    await vi.advanceTimersByTimeAsync(500);
    const afterConflict = shownView(doc.store.getState());
    expect(afterConflict?.name).toBe("Apps (from the other tab)");
    expect(ids(afterConflict)).toEqual(["n_title", "n_second", "n_first"]);
    expect(doc.store.getState().local).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(500);
    const retries = net.calls("PATCH", VIEW_ID);
    expect(retries).toHaveLength(2);
    expect(JSON.parse(String(retries[1]![1]!.body)).baseRevision).toBe(3);
    expect(doc.store.getState()).toMatchObject({ revision: 4, local: [] });
    expect(ids(shownView(doc.store.getState()))).toEqual(["n_title", "n_second", "n_first"]);
  });

  it("keeps unsaved edits visible when a save fails for another reason", async () => {
    net.routes.set(`PATCH /api/blackboard/views/${VIEW_ID}`, () => respond({ error: "pg: 10.0.0.5 refused" }, 500));
    doc.edit(MOVE_DOWN, "Moved a block");
    await vi.advanceTimersByTimeAsync(500);
    const state = doc.store.getState();
    expect(state.local).toHaveLength(1);
    expect(ids(shownView(state))).toEqual(["n_title", "n_second", "n_first"]);
    expect(state.notice).toBe("Your change is not saved yet. Matrix will try again with your next change.");
  });

  it("never reopens or overwrites a view the owner left while its save was in flight, and still saves the edit", async () => {
    let settle!: (response: Response) => void;
    net.routes.set(`PATCH /api/blackboard/views/${VIEW_ID}`, () => new Promise<Response>((resolve) => {
      settle = resolve;
    }));
    doc.edit(MOVE_DOWN, "Moved a block");
    await vi.advanceTimersByTimeAsync(500);
    await doc.open(OTHER_VIEW_ID);

    net.routes.set(`GET /api/blackboard/views/${VIEW_ID}`, () => respond({ view: sampleView(VIEW_ID, "Changed elsewhere"), revision: 3 }));
    const retried = vi.fn(() => respond({ revision: 4 }));
    settle(respond({ error: "This view changed. Reload it and try again.", latestRevision: 3 }, 409));
    net.routes.set(`PATCH /api/blackboard/views/${VIEW_ID}`, retried);
    await vi.advanceTimersByTimeAsync(2_000);

    const state = doc.store.getState();
    expect(state.viewId).toBe(OTHER_VIEW_ID);
    expect(state.base?.name).toBe("Other");
    expect(state.revision).toBe(5);
    expect(retried).toHaveBeenCalledTimes(1);
    const resent = net.calls("PATCH", VIEW_ID).at(-1)!;
    expect(JSON.parse(String(resent[1]!.body))).toMatchObject({ baseRevision: 3, ops: MOVE_DOWN });
  });

  it("saves the edits of a view the owner leaves before the debounce fires", async () => {
    doc.edit(MOVE_DOWN, "Moved a block");
    await doc.open(OTHER_VIEW_ID);
    expect(net.calls("PATCH", VIEW_ID)).toHaveLength(1);
    expect(doc.store.getState()).toMatchObject({ viewId: OTHER_VIEW_ID, local: [] });
  });

  it("applies a peer's next patch once and refetches when it skipped a revision", async () => {
    doc.remote({ type: "view.patched", viewId: VIEW_ID, revision: 2, ops: [{ op: "replace", path: "/name", value: "Peer" }] });
    expect(doc.store.getState()).toMatchObject({ revision: 2 });
    expect(doc.store.getState().base?.name).toBe("Peer");
    doc.remote({ type: "view.patched", viewId: VIEW_ID, revision: 2, ops: [{ op: "replace", path: "/name", value: "Again" }] });
    expect(doc.store.getState().base?.name).toBe("Peer");

    net.routes.set(`GET /api/blackboard/views/${VIEW_ID}`, () => respond({ view: sampleView(VIEW_ID, "Refetched"), revision: 9 }));
    doc.remote({ type: "view.patched", viewId: VIEW_ID, revision: 5, ops: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(doc.store.getState()).toMatchObject({ revision: 9 });
    expect(doc.store.getState().base?.name).toBe("Refetched");
  });
});

describe("renderer on the board", () => {
  let net: ReturnType<typeof router>;

  function surface() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <BlackboardSurface gatewayUrl="http://gateway" />
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
    FakeSocket.reset();
    vi.stubGlobal("WebSocket", FakeSocket);
    useBlackboardAvailability.setState({ available: true });
    useDesktopMode.setState({ mode: "blackboard", previousMode: null, _hydrated: true });
    net = router();
    const view = { ...sampleView(), sources: { apps: { op: "apps.list", live: true } }, root: { ...sampleView().root, children: [...sampleView().root.children, { id: "n_count", type: "stat", props: { label: "Apps installed" }, bind: { value: "apps | count" } }] } };
    net.routes.set("GET /api/blackboard/space", () => respond({ revision: 1, space: { home: VIEW_ID, views: [VIEW_ID], theme: { preset: "night" }, composer: { rest: "bottom", voice: "tap", model: "auto" } } }));
    net.routes.set(`GET /api/blackboard/views/${VIEW_ID}`, () => respond({ view, revision: 1 }));
    net.routes.set(`POST /api/blackboard/views/${VIEW_ID}/data`, () => respond({ apps: { ok: true, data: [{ slug: "a" }, { slug: "b" }] } }));
    net.routes.set("POST /api/blackboard/compose", () => respond({ turnId: TURN_ID }, 202));
  });

  async function ask(words: string) {
    const input = await screen.findByRole("textbox", { name: /tell matrix/i });
    fireEvent.change(input, { target: { value: words } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() => expect(net.calls("POST", "/api/blackboard/compose")).toHaveLength(1));
  }

  it("follows the open view over the socket and draws live source results", async () => {
    surface();
    expect(await screen.findByText("2")).toBeTruthy();
    const socket = FakeSocket.latest();
    act(() => socket.accept());
    await vi.waitFor(() => expect(socket.sent).toContainEqual({ type: "view.subscribe", viewId: VIEW_ID }));
    act(() => socket.emit({ type: "source.changed", viewId: VIEW_ID, source: "apps", result: { ok: true, data: [{}, {}, {}, {}, {}] } }));
    expect(await screen.findByText("5")).toBeTruthy();
  });

  it("draws streamed draft ops and removes them when the turn fails, without saving anything", async () => {
    surface();
    await screen.findByText("First");
    act(() => FakeSocket.latest().accept());
    await ask("add a note");
    const socket = FakeSocket.latest();
    act(() => socket.emit({ type: "compose.op", turnId: TURN_ID, viewId: VIEW_ID, ops: [{ op: "add", path: "/root/children/0", value: { id: "n_note", type: "text", props: { text: "Drafted note" } } }] }));
    expect(await screen.findByText("Drafted note")).toBeTruthy();

    act(() => socket.emit({ type: "compose.failed", turnId: TURN_ID, code: "timeout", message: "Matrix took too long. Your view is unchanged." }));
    expect(await screen.findByText("Matrix took too long. Your view is unchanged.")).toBeTruthy();
    expect(screen.queryByText("Drafted note")).toBeNull();
    expect(screen.getByText("First")).toBeTruthy();
    expect(net.fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
  });

  it("reloads the committed revision when the turn is done and keeps the draft until it arrives", async () => {
    surface();
    await screen.findByText("First");
    act(() => FakeSocket.latest().accept());
    await ask("add a note");
    const socket = FakeSocket.latest();
    const committed = { ...sampleView(), root: { ...sampleView().root, children: [{ id: "n_note", type: "text", props: { text: "Saved note" } }] } };
    net.routes.set(`GET /api/blackboard/views/${VIEW_ID}`, () => respond({ view: committed, revision: 2 }));
    act(() => socket.emit({ type: "compose.op", turnId: TURN_ID, viewId: VIEW_ID, ops: [{ op: "add", path: "/root/children/0", value: { id: "n_note", type: "text", props: { text: "Saved note" } } }] }));
    act(() => socket.emit({ type: "compose.done", turnId: TURN_ID, viewId: VIEW_ID, revision: 2, summary: "Added a note" }));
    expect(await screen.findByText("Added a note")).toBeTruthy();
    await vi.waitFor(() => expect(screen.queryByText("First")).toBeNull());
    expect(screen.getAllByText("Saved note")).toHaveLength(1);
  });
});

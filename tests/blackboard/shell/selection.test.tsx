// @vitest-environment jsdom
// Spec 2797 → C3 selection and "Change with Matrix" (T076), plus the compose
// client wired into the host: questions, trust prompts and Stop. Faults
// caught: the menu drawn inside the view frame (where a view could cover or
// imitate it); a selection that does not reach the compose request by stable
// node id; a cleared selection still sent; Move edits that are not shown at
// once or not saved; a `compose.ask` or trust request that never reaches the
// host; Stop not reaching the gateway.
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useDesktopMode } from "../../../shell/src/stores/desktop-mode";
import { useBlackboardAvailability } from "../../../shell/src/blackboard/availability";
import { useSelection } from "../../../shell/src/blackboard/select/store";
import { BlackboardSurface } from "../../../shell/src/blackboard/BlackboardSurface";
import { FakeSocket, respond, sampleView, TURN_ID, VIEW_ID } from "./realtime-fakes";

vi.mock("../../../shell/src/components/Settings", () => ({ Settings: () => null }));
vi.mock("../../../shell/src/lib/websocket-auth", () => ({
  buildAuthenticatedWebSocketUrl: async () => "ws://gateway/ws/blackboard?token=t",
}));

let fetchMock: ReturnType<typeof vi.fn>;
const routes = new Map<string, (init?: RequestInit) => Response>();

function calls(method: string, suffix: string) {
  return fetchMock.mock.calls.filter(([url, init]) => ((init as RequestInit | undefined)?.method ?? "GET") === method && String(url).endsWith(suffix));
}

function lastBody(method: string, suffix: string) {
  return JSON.parse(String((calls(method, suffix).at(-1)![1] as RequestInit).body));
}

async function board() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <QueryClientProvider client={client}>
      <BlackboardSurface gatewayUrl="http://gateway" />
    </QueryClientProvider>,
  );
  await screen.findByText("First");
  act(() => FakeSocket.latest().accept());
  return utils;
}

function node(container: HTMLElement, id: string) {
  return container.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;
}

async function send(words: string) {
  const input = screen.getByRole("textbox", { name: /tell matrix/i });
  fireEvent.change(input, { target: { value: words } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await vi.waitFor(() => expect(screen.queryByRole("button", { name: "Send" })).toBeNull());
}

beforeEach(() => {
  FakeSocket.reset();
  vi.stubGlobal("WebSocket", FakeSocket);
  useSelection.getState().clear();
  useBlackboardAvailability.setState({ available: true });
  useDesktopMode.setState({ mode: "blackboard", previousMode: null, _hydrated: true });
  routes.clear();
  routes.set("GET /api/blackboard/space", () => respond({ revision: 1, space: { home: VIEW_ID, views: [VIEW_ID], theme: { preset: "night" }, composer: { rest: "bottom", voice: "tap", model: "auto" } } }));
  routes.set(`GET /api/blackboard/views/${VIEW_ID}`, () => respond({ view: sampleView(), revision: 1 }));
  routes.set("POST /api/blackboard/compose", () => respond({ turnId: TURN_ID }, 202));
  routes.set(`PATCH /api/blackboard/views/${VIEW_ID}`, () => respond({ revision: 2 }));
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handler = routes.get(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
    return handler ? handler(init) : respond({ error: "Not found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Change with Matrix", () => {
  it("opens the host's menu on a block, outside the view frame, and targets that block's stable id", async () => {
    const { container } = await board();
    fireEvent.contextMenu(node(container, "n_first"), { clientX: 120, clientY: 80 });
    const menu = await screen.findByRole("menu");
    expect(container.querySelector("[data-blackboard-host]")!.contains(menu)).toBe(true);
    expect(container.querySelector("[data-blackboard-views]")!.contains(menu)).toBe(false);
    expect(node(container, "n_first").dataset.selected).toBe("");

    fireEvent.click(within(menu).getByRole("menuitem", { name: "Change with Matrix" }));
    expect(await screen.findByRole("button", { name: "Stop acting on First" })).toBeTruthy();
    await send("make it bigger");
    expect(lastBody("POST", "/api/blackboard/compose").context).toEqual({ viewId: VIEW_ID, nodeIds: ["n_first"] });
  });

  it("sends only the view once the owner clears the selection", async () => {
    const { container } = await board();
    fireEvent.contextMenu(node(container, "n_second"), { clientX: 10, clientY: 10 });
    fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Change with Matrix" }));
    fireEvent.click(await screen.findByRole("button", { name: "Stop acting on Second" }));
    expect(node(container, "n_second").dataset.selected).toBeUndefined();
    await send("make it bigger");
    expect(lastBody("POST", "/api/blackboard/compose").context).toEqual({ viewId: VIEW_ID });
  });

  it("opens from the keyboard and names the view when the owner picks the whole view", async () => {
    const { container } = await board();
    fireEvent.keyDown(node(container, "n_root"), { key: "F10", shiftKey: true });
    const menu = await screen.findByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "Move up" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Change with Matrix" }));
    expect(await screen.findByRole("button", { name: "Stop acting on Apps" })).toBeTruthy();
  });

  it("moves a block at once and saves the move", async () => {
    const { container } = await board();
    fireEvent.contextMenu(node(container, "n_first"), { clientX: 10, clientY: 10 });
    fireEvent.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Move down" }));
    const order = () => [...container.querySelectorAll<HTMLElement>("[data-node-id]")].map((element) => element.dataset.nodeId);
    expect(order()).toEqual(["n_root", "n_title", "n_second", "n_first"]);
    await vi.waitFor(() => expect(calls("PATCH", `/views/${VIEW_ID}`)).toHaveLength(1), { timeout: 2_000 });
    expect(lastBody("PATCH", `/views/${VIEW_ID}`)).toMatchObject({ baseRevision: 1, summary: "Moved a block" });
  });
});

describe("the compose client in the host", () => {
  it("draws a question from the turn and sends the owner's answer", async () => {
    await board();
    await send("plan my week");
    routes.set(`POST /api/blackboard/compose/${TURN_ID}/answer`, () => respond({ ok: true }));
    act(() => FakeSocket.latest().emit({ type: "compose.ask", turnId: TURN_ID, questionId: "q_0123456789abcdef", text: "Which week?", options: ["This week", "Next week"] }));
    const card = await screen.findByRole("group", { name: "Which week?" });
    fireEvent.click(within(card).getByRole("button", { name: "Next week" }));
    await vi.waitFor(() => expect(screen.queryByRole("group", { name: "Which week?" })).toBeNull());
    expect(lastBody("POST", "/answer")).toEqual({ questionId: "q_0123456789abcdef", answer: "Next week" });
  });

  it("opens a trust prompt above an inert board and answers it through the socket", async () => {
    const { container } = await board();
    const socket = FakeSocket.latest();
    act(() => socket.emit({ type: "trust.request", request: { kind: "command", id: "tr_1", actor: "Matrix", command: "rm -rf build" } }));
    const dialog = await screen.findByRole("alertdialog");
    expect(container.querySelector("[data-blackboard-views]")!.hasAttribute("inert")).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Deny" }));
    expect(socket.sent).toContainEqual({ type: "trust.answer", id: "tr_1", answer: { kind: "command", decision: "deny" } });
    act(() => socket.emit({ type: "trust.resolved", id: "tr_1" }));
    await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("stops a running turn from the composer", async () => {
    await board();
    await send("plan my week");
    routes.set(`POST /api/blackboard/compose/${TURN_ID}/stop`, () => respond({ ok: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect(await screen.findByText("Stopped. Your view is unchanged.")).toBeTruthy();
    expect(calls("POST", `/compose/${TURN_ID}/stop`)).toHaveLength(1);
  });
});

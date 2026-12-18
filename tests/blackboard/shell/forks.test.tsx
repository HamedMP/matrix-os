// @vitest-environment jsdom
// Spec 2797 → rung 4 (Fork) in the host's block menu (T102). Faults caught:
// no "Fork this block" on a built-in, or one offered on a layout that holds
// other blocks; "Use my fork everywhere" missing once a fork exists, or not
// reaching the gateway; an Undo after a switch that does not send exactly the
// revisions the switch wrote; a fork without its status label or "Reset to
// Matrix default"; a newer original applied without the owner choosing to
// merge; a gateway error string shown to the owner verbatim.
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ForkInfo, OwnerBlockInfo } from "@matrix-os/contracts/blackboard";
import { useDesktopMode } from "../../../shell/src/stores/desktop-mode";
import { useBlackboardAvailability } from "../../../shell/src/blackboard/availability";
import { useSelection } from "../../../shell/src/blackboard/select/store";
import { BlackboardSurface } from "../../../shell/src/blackboard/BlackboardSurface";
import { radialClockManifest } from "../fixtures/owner-block";
import { FakeSocket, respond, sampleView, VIEW_ID } from "./realtime-fakes";

vi.mock("../../../shell/src/components/Settings", () => ({ Settings: () => null }));
vi.mock("../../../shell/src/lib/websocket-auth", () => ({
  buildAuthenticatedWebSocketUrl: async () => "ws://gateway/ws/blackboard?token=t",
}));

const FORK = "owner.text-mine";
const FORK_BLOCK: OwnerBlockInfo = {
  type: FORK, appSlug: "block-text-mine", revision: 1, origin: "owner", grants: [],
  manifest: radialClockManifest({ type: FORK, binds: {}, events: {}, a11y: { role: "group", label: "Your text" }, forkedFrom: { type: "text", version: 1 } }),
};
const fork = (offer: ForkInfo["offer"] = null): ForkInfo => ({ type: FORK, name: "Your Text", forkedFrom: { type: "text", version: 1 }, latest: offer ? offer.to : 1, offer });

let fetchMock: ReturnType<typeof vi.fn>;
const routes = new Map<string, (init?: RequestInit) => Response>();
let view = sampleView();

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
  await screen.findByText("Today");
  act(() => FakeSocket.latest().accept());
  await vi.waitFor(() => expect(calls("GET", "/api/blackboard/forks")).not.toHaveLength(0));
  return utils;
}

async function menuOn(container: HTMLElement, nodeId: string) {
  await vi.waitFor(() => expect(container.querySelector(`[data-node-id="${nodeId}"]`)).toBeTruthy());
  fireEvent.contextMenu(container.querySelector(`[data-node-id="${nodeId}"]`)!, { clientX: 40, clientY: 40 });
  return screen.findByRole("menu");
}

beforeEach(() => {
  FakeSocket.reset();
  vi.stubGlobal("WebSocket", FakeSocket);
  useSelection.getState().clear();
  useBlackboardAvailability.setState({ available: true });
  useDesktopMode.setState({ mode: "blackboard", previousMode: null, _hydrated: true });
  view = sampleView();
  routes.clear();
  routes.set("GET /api/blackboard/space", () => respond({ revision: 1, space: { home: VIEW_ID, views: [VIEW_ID], theme: { preset: "night" }, composer: { rest: "bottom", voice: "tap", model: "auto" } } }));
  routes.set(`GET /api/blackboard/views/${VIEW_ID}`, () => respond({ view, revision: 1 }));
  routes.set("GET /api/blackboard/owner-blocks", () => respond({ blocks: [] }));
  routes.set("GET /api/blackboard/forks", () => respond({ forks: [] }));
  routes.set("POST /api/apps/block-text-mine/session", () => respond({ expiresAt: Date.now() + 60_000 }));
  routes.set("GET /apps/block-text-mine/", () => new Response("<!doctype html><div id=root></div>", { headers: { "content-type": "text/html" } }));
  routes.set("POST /api/blackboard/owner-blocks/text-mine/drawn", () => respond({ ok: true }));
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

describe("forking a built-in from its menu", () => {
  it("offers Fork this block on a built-in, never on a layout that holds blocks, and says when it is made", async () => {
    routes.set("POST /api/blackboard/forks", () => respond({ ok: true, type: FORK }));
    const { container } = await board();
    expect(within(await menuOn(container, "n_root")).queryByRole("menuitem", { name: "Fork this block" })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    fireEvent.click(within(await menuOn(container, "n_first")).getByRole("menuitem", { name: "Fork this block" }));
    await screen.findByText(/Forked Text/);
    expect(lastBody("POST", "/api/blackboard/forks")).toEqual({ type: "text" });
  });

  it("switches every use to the fork and undoes exactly what the switch wrote", async () => {
    routes.set("GET /api/blackboard/forks", () => respond({ forks: [fork()] }));
    routes.set(`POST /api/blackboard/forks/text-mine/use`, () => respond({ changes: [{ viewId: VIEW_ID, revision: 2 }, { viewId: "view_01JF9M4TBBBBBBBBBBBBBBBBBB", revision: 5 }] }));
    routes.set("POST /api/blackboard/forks/undo", () => respond({ changes: [{ viewId: VIEW_ID, revision: 3 }] }));
    const { container } = await board();
    const menu = await menuOn(container, "n_first");
    expect(within(menu).queryByRole("menuitem", { name: "Fork this block" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Use my fork everywhere" }));

    await screen.findByText("Using your Text everywhere");
    expect(lastBody("POST", "/forks/text-mine/use")).toMatchObject({ mutationId: expect.stringMatching(/^m_/) });
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await screen.findByText("Undone");
    expect(lastBody("POST", "/forks/undo").changes).toEqual([{ viewId: VIEW_ID, revision: 2 }, { viewId: "view_01JF9M4TBBBBBBBBBBBBBBBBBB", revision: 5 }]);
  });

  it("shows a fixed message when the gateway refuses, not the gateway's text", async () => {
    routes.set("POST /api/blackboard/forks", () => respond({ error: "/home/matrix/apps exploded", code: "busy" }, 409));
    const { container } = await board();
    fireEvent.click(within(await menuOn(container, "n_first")).getByRole("menuitem", { name: "Fork this block" }));
    await screen.findByText("Another block is being made. Try again when it is done.");
    expect(screen.queryByText(/exploded/)).toBeNull();
  });
});

describe("a fork's own menu", () => {
  beforeEach(() => {
    view = sampleView();
    view.root.children[1] = { id: "n_first", type: FORK } as (typeof view.root.children)[number];
    routes.set("GET /api/blackboard/owner-blocks", () => respond({ blocks: [FORK_BLOCK] }));
  });

  it("names what it was forked from and resets to the Matrix default", async () => {
    routes.set("GET /api/blackboard/forks", () => respond({ forks: [fork()] }));
    routes.set("POST /api/blackboard/forks/text-mine/reset", () => respond({ changes: [{ viewId: VIEW_ID, revision: 2 }] }));
    const { container } = await board();
    const menu = await menuOn(container, "n_first");
    expect(within(menu).getByText("Your fork of Text")).toBeTruthy();
    expect(within(menu).queryByRole("menuitem", { name: /Merge/ })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Reset to Matrix default" }));
    await screen.findByText("Text is back to the Matrix default");
    expect(calls("POST", "/forks/text-mine/reset")).toHaveLength(1);
  });

  it("offers Matrix's update and changes nothing until the owner merges or keeps their version", async () => {
    routes.set("GET /api/blackboard/forks", () => respond({ forks: [fork({ from: 1, to: 2 })] }));
    routes.set("POST /api/blackboard/forks/text-mine/merge", () => respond({ ok: true, type: FORK, conflicts: ["summary"] }));
    routes.set("POST /api/blackboard/forks/text-mine/keep", () => respond({ ok: true }));
    const { container } = await board();
    let menu = await menuOn(container, "n_first");
    expect(within(menu).getByText("Matrix updated Text")).toBeTruthy();
    expect(calls("POST", "/merge")).toHaveLength(0);

    fireEvent.click(within(menu).getByRole("menuitem", { name: "Keep my version" }));
    await screen.findByText("Kept your version");
    expect(lastBody("POST", "/forks/text-mine/keep")).toEqual({ version: 2 });

    menu = await menuOn(container, "n_first");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Merge Matrix's update" }));
    await screen.findByText("Merged Matrix's update. Your changes to summary stayed.");
  });
});

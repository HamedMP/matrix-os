// @vitest-environment jsdom
// Spec 2797 → Owner-made blocks, C5 (T083), and block events running a view's
// own actions (deferred from C4). Faults caught: an owner-made block loaded
// outside the sandbox, without the app CSP, or with the app's full bridge;
// its theme or bound data not reaching it; a frame that can escape its box or
// sit above the host layer; a render error that blanks the view instead of
// showing the block's error state; a message from another frame, or an event
// the manifest never declared, running an action; a block event that never
// reaches the gateway; a host op or a draft's event sent to the gateway; a
// risky action that runs instead of raising the host's trust prompt.
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BlackboardView, OwnerBlockInfo } from "@matrix-os/contracts/blackboard";
import { Renderer, type SourceResults } from "../../../shell/src/blackboard/host/Renderer";
import { HostLayer } from "../../../shell/src/blackboard/host/HostLayer";
import { WebBlackboardHost } from "../../../shell/src/blackboard/BlackboardSurface";
import { DEFAULT_COMPOSER } from "../../../shell/src/blackboard/host/safe-mode";
import { BlackboardSurface } from "../../../shell/src/blackboard/BlackboardSurface";
import { useBlackboardAvailability } from "../../../shell/src/blackboard/availability";
import { useDesktopMode } from "../../../shell/src/stores/desktop-mode";
import { FakeSocket, respond, sampleView, VIEW_ID } from "./realtime-fakes";
import { radialClockManifest } from "../fixtures/owner-block";

vi.mock("../../../shell/src/components/Settings", () => ({ Settings: () => null }));
vi.mock("../../../shell/src/lib/websocket-auth", () => ({
  buildAuthenticatedWebSocketUrl: async () => "ws://gateway/ws/blackboard?token=t",
}));

const BLOCK: OwnerBlockInfo = {
  type: "owner.radial-clock", appSlug: "block-radial-clock", revision: 1, manifest: radialClockManifest(), origin: "owner", grants: [],
};
const BLOCK_HTML = "<!doctype html><html><head><script type=module src=./assets/index.js></script></head><body><div id=root></div></body></html>";
const MEETINGS = [{ title: "Standup", start: "2026-12-16T09:00:00Z", end: "2026-12-16T09:15:00Z" }];

function clockView(): BlackboardView {
  return {
    id: VIEW_ID, kind: "app", name: "Day", apps: [],
    sources: { meetings: { op: "apps.list" } },
    root: {
      id: "n_root", type: "layout.stack", children: [
        { id: "n_title", type: "text", props: { text: "Today" } },
        { id: "n_clock", type: "owner.radial-clock", bind: { meetings: "meetings" }, actions: { select: { op: "chats.send", input: { text: "{{row.title}}" } } } },
      ],
    },
  };
}

type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;
function router() {
  const routes = new Map<string, Handler>();
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handler = routes.get(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
    return handler ? handler(init) : respond({ error: "Not found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  const calls = (method: string, suffix: string) => fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? "GET") === method && String(url).endsWith(suffix));
  routes.set("POST /api/apps/block-radial-clock/session", () => respond({ expiresAt: Date.now() + 60_000 }));
  routes.set("GET /apps/block-radial-clock/", () => new Response(BLOCK_HTML, { headers: { "content-type": "text/html" } }));
  routes.set("POST /api/blackboard/owner-blocks/radial-clock/drawn", () => respond({ ok: true }));
  return { routes, calls };
}

const RESULTS: SourceResults = { meetings: { ok: true, data: MEETINGS } };

function board(onAction = vi.fn()) {
  const utils = render(
    <HostLayer
      empty={false}
      settings={DEFAULT_COMPOSER}
      views={<Renderer view={clockView()} results={RESULTS} width={900} onAction={onAction} owner={{ blocks: new Map([[BLOCK.type, BLOCK]]), theme: { preset: "paper" }, gatewayUrl: "http://gateway" }} />}
      phase={{ kind: "idle" }} model="auto" onModelChange={() => undefined} onSubmit={() => undefined} onStop={() => undefined}
    />,
    { wrapper: WebBlackboardHost },
  );
  return { ...utils, onAction };
}

async function frameOf(): Promise<HTMLIFrameElement> {
  const frame = (await screen.findByTitle("Meeting clock")) as HTMLIFrameElement;
  await vi.waitFor(() => expect(frame.getAttribute("srcdoc")).toBeTruthy());
  return frame;
}

function fromFrame(frame: HTMLIFrameElement, data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, source: frame.contentWindow }));
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("owner-made block in the sandbox", () => {
  let net: ReturnType<typeof router>;
  beforeEach(() => {
    net = router();
  });

  it("loads its app bundle into a null-origin srcdoc frame with the app CSP, its theme variables and its bound data", async () => {
    board();
    const frame = await frameOf();
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toBeNull();
    const doc = frame.getAttribute("srcdoc")!;
    expect(doc).toContain("connect-src 'self'");
    expect(doc).toContain('<base href="http://gateway/apps/block-radial-clock/">');
    expect(doc).toContain("--bg");
    expect(doc).toContain("Standup");
    expect(doc).toContain("bb:block-emit");
    expect(doc).not.toContain("/api/bridge/query");
    expect(net.calls("POST", "/api/apps/block-radial-clock/session")).toHaveLength(1);
    expect(net.calls("POST", "/owner-blocks/radial-clock/drawn")).toHaveLength(1);
    expect(screen.getByText("Today")).toBeTruthy();
  });

  it("stays inside the views layer, clipped to its box, and goes inert under a trust prompt", async () => {
    const { container, rerender } = board();
    const frame = await frameOf();
    const views = container.querySelector("[data-blackboard-views]")!;
    expect(views.contains(frame)).toBe(true);
    expect(container.querySelector("[data-blackboard-host]")!.contains(frame)).toBe(false);
    const clip = frame.closest("[data-owner-block]") as HTMLElement;
    expect(clip.style.contain).toBe("paint");
    expect(clip.style.overflow).toBe("hidden");
    expect(clip.style.isolation).toBe("isolate");
    for (const power of ["allow-same-origin", "allow-top-navigation", "allow-popups", "allow-modals", "allow-forms"]) {
      expect(frame.getAttribute("sandbox")).not.toContain(power);
    }
    rerender(
      <HostLayer
        empty={false} settings={DEFAULT_COMPOSER}
        views={<Renderer view={clockView()} results={RESULTS} width={900} owner={{ blocks: new Map([[BLOCK.type, BLOCK]]), theme: { preset: "paper" }, gatewayUrl: "http://gateway" }} />}
        trust={{ kind: "grant", id: "tr_0123456789abcdef", block: "Meeting clock", capabilities: ["db"] }} onTrustAnswer={() => undefined}
        phase={{ kind: "idle" }} model="auto" onModelChange={() => undefined} onSubmit={() => undefined} onStop={() => undefined}
      />,
    );
    expect(views.hasAttribute("inert")).toBe(true);
  });

  it("shows its error state when it throws while rendering, and the rest of the view keeps drawing", async () => {
    board();
    const frame = await frameOf();
    fromFrame(frame, { type: "bb:block-fail", block: "owner.radial-clock" });
    expect(await screen.findByText("This could not load.")).toBeTruthy();
    expect(screen.queryByTitle("Meeting clock")).toBeNull();
    expect(screen.getByText("Today")).toBeTruthy();
  });

  it("passes a declared event from its own frame to the host, and ignores other frames and undeclared events", async () => {
    const { onAction } = board();
    const frame = await frameOf();
    window.dispatchEvent(new MessageEvent("message", { data: { type: "bb:block-emit", block: "owner.radial-clock", event: "select", payload: {} }, source: window }));
    fromFrame(frame, { type: "bb:block-emit", block: "owner.radial-clock", event: "delete", payload: {} });
    fromFrame(frame, { type: "bb:block-emit", block: "owner.other", event: "select", payload: {} });
    expect(onAction).not.toHaveBeenCalled();
    fromFrame(frame, { type: "bb:block-emit", block: "owner.radial-clock", event: "select", payload: { row: MEETINGS[0] } });
    expect(onAction).toHaveBeenCalledWith("n_clock", "select", { row: MEETINGS[0] });
  });

  it("draws nothing for an owner-made block that is not in the owner's catalog", () => {
    render(<Renderer view={clockView()} results={RESULTS} width={900} owner={{ blocks: new Map(), theme: { preset: "night" }, gatewayUrl: "http://gateway" }} />);
    expect(screen.queryByTitle("Meeting clock")).toBeNull();
    expect(screen.getByText("Today")).toBeTruthy();
  });
});

describe("block events run the view's own actions", () => {
  let net: ReturnType<typeof router>;
  let view: BlackboardView;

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
    const base = sampleView();
    view = {
      ...base, apps: [],
      root: {
        ...base.root,
        children: [
          ...base.root.children,
          { id: "n_send", type: "button", props: { label: "Send summary" }, actions: { press: { op: "chats.send", input: { text: "Summary" } } } },
          { id: "n_local", type: "button", props: { label: "Open details" }, actions: { press: { op: "view.open", input: { view: VIEW_ID } } } },
        ],
      },
    };
    net.routes.set("GET /api/blackboard/space", () => respond({ revision: 1, space: { home: VIEW_ID, views: [VIEW_ID], theme: { preset: "night" }, composer: { rest: "bottom", voice: "tap", model: "auto" } } }));
    net.routes.set(`GET /api/blackboard/views/${VIEW_ID}`, () => respond({ view, revision: 1 }));
    net.routes.set("GET /api/blackboard/owner-blocks", () => respond({ blocks: [] }));
  });

  it("sends the node and event to the actions route, and a risky one raises the host's trust prompt", async () => {
    net.routes.set(`POST /api/blackboard/views/${VIEW_ID}/actions`, () => respond({ ok: false, code: "approval_required", trustId: "tr_0123456789abcdef" }, 202));
    surface();
    fireEvent.click(await screen.findByRole("button", { name: "Send summary" }));
    await vi.waitFor(() => expect(net.calls("POST", `/views/${VIEW_ID}/actions`)).toHaveLength(1));
    expect(JSON.parse(String(net.calls("POST", `/views/${VIEW_ID}/actions`)[0]![1]!.body))).toEqual({ nodeId: "n_send", event: "press" });

    const socket = FakeSocket.latest();
    act(() => socket.accept());
    act(() => socket.emit({ type: "trust.request", request: { kind: "permission", id: "tr_0123456789abcdef", view: "Apps", scope: "chats.send" } }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(screen.queryByText("That did not run. Try again in a moment.")).toBeNull();
  });

  it("never sends a host op to the gateway, and says so when an action fails", async () => {
    net.routes.set(`POST /api/blackboard/views/${VIEW_ID}/actions`, () => respond({ error: "Blackboard request failed" }, 503));
    surface();
    fireEvent.click(await screen.findByRole("button", { name: "Open details" }));
    fireEvent.click(screen.getByRole("button", { name: "Send summary" }));
    await vi.waitFor(() => expect(net.calls("POST", `/views/${VIEW_ID}/actions`)).toHaveLength(1));
    expect(JSON.parse(String(net.calls("POST", `/views/${VIEW_ID}/actions`)[0]![1]!.body)).nodeId).toBe("n_send");
    expect(await screen.findByText("That did not run. Try again in a moment.")).toBeTruthy();
  });
});

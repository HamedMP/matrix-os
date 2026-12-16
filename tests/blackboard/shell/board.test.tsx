// @vitest-environment jsdom
// Spec 2797 → C2: the blackboard surface loads the owner's space and draws the
// empty board or the home view under the host layer. Faults caught: a new
// owner seeing anything but the empty board; the home view not drawn or drawn
// with figures that do not come from its bound data; a failed load leaking
// server words or hiding the composer and the system button; a request that
// never reaches the compose route or loses the view it acts on.
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useDesktopMode } from "../../../shell/src/stores/desktop-mode";
import { useBlackboardAvailability } from "../../../shell/src/blackboard/availability";
import { BlackboardSurface } from "../../../shell/src/blackboard/BlackboardSurface";
import { FakeSocket } from "./realtime-fakes";

vi.mock("../../../shell/src/components/Settings", () => ({ Settings: () => null }));
vi.mock("../../../shell/src/components/AppViewer", () => ({
  AppViewer: ({ path }: { path: string }) => <iframe title={`app ${path}`} data-app-path={path} />,
}));
vi.mock("../../../shell/src/lib/websocket-auth", () => ({
  buildAuthenticatedWebSocketUrl: async () => "ws://gateway/ws/blackboard?token=t",
}));

const VIEW_ID = "view_01JF9M4TAAAAAAAAAAAAAAAAAA";
const view = {
  id: VIEW_ID,
  kind: "app",
  name: "Apps",
  sources: { apps: { op: "apps.list" } },
  root: { id: "n_root", type: "layout.stack", children: [{ id: "n_count", type: "stat", props: { label: "Apps installed" }, bind: { value: "apps | count" } }] },
};

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function space(home: string | null, rest: "center" | "bottom" | "orb" = "center") {
  return { revision: 1, space: { home, views: home ? [home] : [], theme: { preset: "night" }, composer: { rest, voice: "tap", model: "auto" } } };
}

function surface() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <BlackboardSurface gatewayUrl="http://gateway" />
    </QueryClientProvider>,
  );
}

describe("blackboard surface", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let home: string | null;
  let failing: boolean;
  let starterStatus: number;

  beforeEach(() => {
    home = null;
    failing = false;
    starterStatus = 201;
    useBlackboardAvailability.setState({ available: true });
    useDesktopMode.setState({ mode: "blackboard", previousMode: null, _hydrated: true });
    fetchMock = vi.fn(async (url: string) => {
      if (failing) return respond({ error: "pg: connection to 10.0.0.5 refused" }, 500);
      if (url.endsWith("/api/blackboard/space")) return respond(space(home));
      if (url.endsWith("/api/blackboard/starters/desktop")) {
        if (starterStatus >= 400) return respond({ error: "ENOENT: /home/matrix/home/shell-templates" }, starterStatus);
        home = VIEW_ID;
        return respond({ viewId: VIEW_ID, created: true }, starterStatus);
      }
      if (url.endsWith("/api/blackboard/suggested/money")) {
        if (starterStatus >= 400) return respond({ error: "pg: relation 10.0.0.5" }, starterStatus);
        home = VIEW_ID;
        return respond({ viewId: VIEW_ID, created: true, home: true }, starterStatus);
      }
      if (url.endsWith(`/api/blackboard/views/${VIEW_ID}`)) return respond({ view, revision: 1 });
      if (url.endsWith(`/api/blackboard/views/${VIEW_ID}/data`)) return respond({ apps: { ok: true, data: [{ slug: "a" }, { slug: "b" }, { slug: "c" }] } });
      return respond({}, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("WebSocket", FakeSocket);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("starts a new owner on the empty board with the composer and three suggestions", async () => {
    surface();
    expect(await screen.findByRole("list", { name: "Suggestions" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: /tell matrix/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: "System" })).toBeTruthy();
  });

  it("draws the home view with figures from its bound data, under the host layer", async () => {
    home = VIEW_ID;
    const { container } = surface();
    expect(await screen.findByText("3")).toBeTruthy();
    expect(screen.getByText("Apps installed")).toBeTruthy();
    expect(container.querySelector("[data-blackboard-views]")?.contains(screen.getByText("Apps installed"))).toBe(true);
    expect(screen.queryByRole("list", { name: "Suggestions" })).toBeNull();
    const dataCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/data"));
    expect(dataCall?.[1]).toMatchObject({ method: "POST", body: JSON.stringify({ sources: ["apps"] }) });
    expect((dataCall?.[1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it("keeps the composer and the system button when the board cannot load, and shows only the host's words", async () => {
    failing = true;
    surface();
    expect(await screen.findByText(/could not load your board/i)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/10\.0\.0\.5|pg:/);
    expect(screen.getByRole("textbox", { name: /tell matrix/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: "System" })).toBeTruthy();
  });

  it("starts a compose turn with the owner's words and the board's view", async () => {
    home = VIEW_ID;
    surface();
    await screen.findByText("3");
    fireEvent.change(screen.getByRole("textbox", { name: /tell matrix/i }), { target: { value: "plan my week" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/api/blackboard/compose"))).toBe(true));
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/api/blackboard/compose"));
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({ text: "plan my week", model: "auto", context: { viewId: VIEW_ID } });
  });

  it("copies a starter space through the gateway with one tap and opens its home", async () => {
    surface();
    fireEvent.click(await screen.findByRole("button", { name: "start from someone's" }));
    const starters = screen.getByRole("list", { name: "Starter spaces" });
    expect(Array.from(starters.querySelectorAll("button"), (button) => button.textContent)).toEqual(["Desktop", "Canvas", "Daybook", "Orbit"]);
    fireEvent.click(screen.getByRole("button", { name: "Desktop" }));
    expect(await screen.findByText("Apps installed")).toBeTruthy();
    const calls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/api/blackboard/starters/desktop"));
    expect(calls).toHaveLength(1);
    const init = calls[0]![1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body)).mutationId).toMatch(/^m_[a-f0-9]{32}$/);
  });

  it("says so in the host's words when a starter cannot be copied, and stays on the empty board", async () => {
    starterStatus = 503;
    surface();
    fireEvent.click(await screen.findByRole("button", { name: "start from someone's" }));
    fireEvent.click(screen.getByRole("button", { name: "Desktop" }));
    expect(await screen.findByText(/could not set up that space/i)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/ENOENT|shell-templates/);
    expect(screen.getByRole("list", { name: "Suggestions" })).toBeTruthy();
  });

  it("adds a suggested app through the gateway with one tap and opens it", async () => {
    surface();
    fireEvent.click(await screen.findByRole("button", { name: "start from someone's" }));
    const apps = screen.getByRole("list", { name: "Suggested apps" });
    expect(Array.from(apps.querySelectorAll("button"), (button) => button.textContent)).toEqual(["Notes", "Tasks", "Inbox", "Agent board", "Money"]);
    fireEvent.click(screen.getByRole("button", { name: "Money" }));
    expect(await screen.findByText("Apps installed")).toBeTruthy();
    const calls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/api/blackboard/suggested/money"));
    expect(calls).toHaveLength(1);
    const init = calls[0]![1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body)).mutationId).toMatch(/^m_[a-f0-9]{32}$/);
  });

  it("says so in the host's words when a suggested app cannot be added", async () => {
    starterStatus = 503;
    surface();
    fireEvent.click(await screen.findByRole("button", { name: "start from someone's" }));
    fireEvent.click(screen.getByRole("button", { name: "Money" }));
    expect(await screen.findByText(/could not add that app/i)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/10\.0\.0\.5|pg:/);
    expect(screen.getByRole("list", { name: "Suggestions" })).toBeTruthy();
  });

  it("draws apps in a view with the shell's sandboxed app viewer", async () => {
    home = VIEW_ID;
    const withApp = { ...view, root: { ...view.root, children: [{ id: "n_notes", type: "app.window", bind: { app: "apps | first" } }] } };
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/api/blackboard/space")) return respond(space(home));
      if (url.endsWith(`/api/blackboard/views/${VIEW_ID}`)) return respond({ view: withApp, revision: 1 });
      if (url.endsWith(`/api/blackboard/views/${VIEW_ID}/data`)) return respond({ apps: { ok: true, data: [{ slug: "notes", name: "Notes" }] } });
      return respond({}, 404);
    });
    surface();
    const frame = await screen.findByTitle("app matrix-app:notes");
    expect(frame.getAttribute("data-app-path")).toBe("matrix-app:notes");
  });
});

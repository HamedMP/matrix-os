// @vitest-environment jsdom
// Spec 2797 → C2: the blackboard surface loads the owner's space and draws the
// empty board or the home view under the host layer. Faults caught: a new
// owner seeing anything but the empty board; the home view not drawn or drawn
// with figures that do not come from its bound data; a failed load leaking
// server words or hiding the composer and the system button; composing before
// the compose client exists pretending to work.
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useDesktopMode } from "../../../shell/src/stores/desktop-mode";
import { useBlackboardAvailability } from "../../../shell/src/blackboard/availability";
import { BlackboardSurface } from "../../../shell/src/blackboard/BlackboardSurface";

vi.mock("../../../shell/src/components/Settings", () => ({ Settings: () => null }));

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

  beforeEach(() => {
    home = null;
    failing = false;
    useBlackboardAvailability.setState({ available: true });
    useDesktopMode.setState({ mode: "blackboard", previousMode: null, _hydrated: true });
    fetchMock = vi.fn(async (url: string) => {
      if (failing) return respond({ error: "pg: connection to 10.0.0.5 refused" }, 500);
      if (url.endsWith("/api/blackboard/space")) return respond(space(home));
      if (url.endsWith(`/api/blackboard/views/${VIEW_ID}`)) return respond({ view, revision: 1 });
      if (url.endsWith(`/api/blackboard/views/${VIEW_ID}/data`)) return respond({ apps: { ok: true, data: [{ slug: "a" }, { slug: "b" }, { slug: "c" }] } });
      return respond({}, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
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

  it("says plainly that composing is not connected yet, without calling the gateway", async () => {
    surface();
    const input = await screen.findByRole("textbox", { name: /tell matrix/i });
    const calls = fetchMock.mock.calls.length;
    fireEvent.change(input, { target: { value: "plan my week" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/can't change the board yet/i);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
});

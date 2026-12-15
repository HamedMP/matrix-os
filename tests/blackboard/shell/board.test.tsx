// @vitest-environment jsdom
// Slice: the blackboard screen. Faults caught: the board showing with the flag
// off, a composed view not appearing, figures drawn from anything but bound
// data, and a server error string reaching the owner unfiltered.
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureFlagSource } from "@matrix-os/ui/feature-flags";
import { Blackboard } from "../../../shell/src/blackboard/Blackboard";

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

const off: FeatureFlagSource = { subscribe: (_key, listener) => { listener(false); return () => undefined; } };

describe("blackboard screen", () => {
  let home: string | null;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    home = null;
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/api/blackboard/space")) return respond({ revision: 1, space: { home, views: home ? [home] : [], theme: { preset: "night" }, composer: { rest: "center", voice: "tap", model: "auto" } } });
      if (url.endsWith(`/api/blackboard/views/${VIEW_ID}`)) return respond({ view, revision: 1 });
      if (url.endsWith(`/api/blackboard/views/${VIEW_ID}/data`)) return respond({ results: { apps: { rows: [{ slug: "a" }, { slug: "b" }, { slug: "c" }] } } });
      if (url.endsWith("/api/blackboard/compose")) {
        const body = JSON.parse(String(init?.body));
        if (body.text === "fail") return respond({ error: "pg: connection to 10.0.0.5 refused" }, 500);
        home = VIEW_ID;
        return respond({ viewId: VIEW_ID, revision: 1, summary: "Your apps" }, 201);
      }
      return respond({}, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows nothing but a note when the flag is off", async () => {
    render(<Blackboard gatewayUrl="" featureFlags={off} />);
    expect(await screen.findByText(/not available/i)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("starts as an empty board with the composer and three suggestions", async () => {
    render(<Blackboard gatewayUrl="" />);
    expect(await screen.findByRole("textbox", { name: /tell matrix/i })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^(Show|Watch|Plan) /i })).toHaveLength(3);
  });

  it("builds a view from what the owner types and draws its bound figure", async () => {
    render(<Blackboard gatewayUrl="" />);
    const input = await screen.findByRole("textbox", { name: /tell matrix/i });
    fireEvent.change(input, { target: { value: "show my apps" } });
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });
    expect(await screen.findByText("Your apps")).toBeTruthy();
    expect(await screen.findByText("3")).toBeTruthy();
    expect(screen.getByText("Apps installed")).toBeTruthy();
  });

  it("shows a fixed message, not the server's words, when a turn fails", async () => {
    render(<Blackboard gatewayUrl="" />);
    const input = await screen.findByRole("textbox", { name: /tell matrix/i });
    fireEvent.change(input, { target: { value: "fail" } });
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/10\.0\.0\.5|pg:/);
  });
});

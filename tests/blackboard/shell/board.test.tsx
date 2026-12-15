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
const TURN_ID = "ct_0123456789abcdef01234567";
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
  let turn: "slow" | "failed" | "done" = "done";
  const releaseSlow = () => { turn = "done"; home = VIEW_ID; };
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
        if (body.text === "no model") return respond({ error: "No AI model is ready. Connect one in Settings → Agents & providers.", issues: [] }, 422);
        if (body.text === "slow") turn = "slow";
        else if (body.text === "model down") turn = "failed";
        else { turn = "done"; home = VIEW_ID; }
        return respond({ turnId: TURN_ID }, 202);
      }
      if (url.endsWith(`/api/blackboard/compose/${TURN_ID}`)) {
        if (turn === "slow") return respond({ status: "running" });
        if (turn === "failed") return respond({ status: "failed", error: "Matrix could not reach your AI model. Check AI providers in Settings." });
        return respond({ status: "done", viewId: VIEW_ID, revision: 1, summary: "Your apps" });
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
    render(<Blackboard gatewayUrl="" pollMs={5} />);
    expect(await screen.findByRole("textbox", { name: /tell matrix/i })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^(Show|Watch|Plan) /i })).toHaveLength(3);
  });

  it("builds a view from what the owner types and draws its bound figure", async () => {
    render(<Blackboard gatewayUrl="" pollMs={5} />);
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
    render(<Blackboard gatewayUrl="" pollMs={5} />);
    const input = await screen.findByRole("textbox", { name: /tell matrix/i });
    fireEvent.change(input, { target: { value: "fail" } });
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/10\.0\.0\.5|pg:/);
  });

  it("shows that Matrix is working while a turn runs, then lets the owner send again", async () => {
    render(<Blackboard gatewayUrl="" pollMs={5} />);
    const input = await screen.findByRole("textbox", { name: /tell matrix/i });
    fireEvent.change(input, { target: { value: "slow" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    expect(screen.getByRole("status").textContent).toMatch(/building your view/i);
    expect((screen.getByRole("button", { name: /working/i }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      releaseSlow();
    });
    expect(await screen.findByText("Your apps")).toBeTruthy();
    expect(screen.queryByText(/building your view/i)).toBeNull();
  });

  it("keeps Send disabled until the owner has typed something", async () => {
    render(<Blackboard gatewayUrl="" pollMs={5} />);
    const input = await screen.findByRole("textbox", { name: /tell matrix/i });
    const send = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    fireEvent.change(input, { target: { value: "   " } });
    expect(send().disabled).toBe(true);
    fireEvent.change(input, { target: { value: "plan my week" } });
    expect(send().disabled).toBe(false);
  });

  it("hands the keyboard back to the composer when a turn ends", async () => {
    render(<Blackboard gatewayUrl="" pollMs={5} />);
    const input = await screen.findByRole("textbox", { name: /tell matrix/i });
    fireEvent.change(input, { target: { value: "slow" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    await act(async () => {
      releaseSlow();
    });
    await screen.findByText("Your apps");
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: /tell matrix/i }));
  });

  it("shows the no-model message as written, since the owner can act on it", async () => {
    render(<Blackboard gatewayUrl="" pollMs={5} />);
    const input = await screen.findByRole("textbox", { name: /tell matrix/i });
    fireEvent.change(input, { target: { value: "no model" } });
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });
    expect((await screen.findByRole("alert")).textContent).toBe("No AI model is ready. Connect one in Settings → Agents & providers.");
  });

  it("keeps polling a turn the model is still working on, then shows its failure", async () => {
    render(<Blackboard gatewayUrl="" pollMs={5} />);
    const input = await screen.findByRole("textbox", { name: /tell matrix/i });
    fireEvent.change(input, { target: { value: "model down" } });
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });
    expect((await screen.findByRole("alert")).textContent).toContain("could not reach your AI model");
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith(`/api/blackboard/compose/${TURN_ID}`))).toBe(true);
  });
});

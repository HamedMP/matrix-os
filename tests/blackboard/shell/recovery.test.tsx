// @vitest-environment jsdom
// Spec 2797 → Protected core (recovery, trust prompts), the change ladder's
// rung 1 (T077). Faults caught: Undo that does not restore the revision
// before the turn, or changes the board before the gateway confirms; Versions
// that cannot be reached, restores the wrong revision, or drops the list or
// the board on a failed restore; safe mode that keeps the owner's theme,
// composer style or owner-made blocks, or that a space can hide; composer
// style or theme changes that need a reload; and a permission prompt whose
// risk is worded by the gateway, answered before the owner presses, or closed
// before the gateway resolves it.
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { APP_OS_SCOPES } from "@matrix-os/contracts/app-os";
import type { ComposerSettings, Space } from "@matrix-os/contracts/blackboard";
import { BlockThemeProvider } from "../../../packages/blocks/src/index";
import { useDesktopMode } from "../../../shell/src/stores/desktop-mode";
import { useBlackboardAvailability } from "../../../shell/src/blackboard/availability";
import { BlackboardSurface } from "../../../shell/src/blackboard/BlackboardSurface";
import { HostLayer } from "../../../shell/src/blackboard/host/HostLayer";
import { WebBlackboardHost } from "../../../shell/src/blackboard/BlackboardSurface";
import { safeModeView } from "../../../shell/src/blackboard/host/safe-mode";
import { useSafeMode } from "../../../shell/src/blackboard/host/SafeMode";
import { FakeSocket, respond, sampleView, TURN_ID, VIEW_ID } from "./realtime-fakes";

vi.mock("../../../shell/src/components/Settings", () => ({ Settings: () => null }));
vi.mock("../../../shell/src/lib/websocket-auth", () => ({
  buildAuthenticatedWebSocketUrl: async () => "ws://gateway/ws/blackboard?token=t",
}));

const STYLED: ComposerSettings = { rest: "bottom", voice: "tap", model: "auto", style: { shape: "square", size: "lg", anchor: "left", orb: "accent" } };
const VERSIONS = [
  { revision: 3, summary: "Renamed the title", author: "kernel", at: "2026-12-16T10:00:00.000Z" },
  { revision: 2, summary: "Added a figure", author: "owner", at: "2026-12-16T09:00:00.000Z" },
  { revision: 1, summary: "Created", author: "kernel", at: "2026-12-16T08:00:00.000Z" },
];

type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;

describe("recovery and rung 1 on the blackboard", () => {
  let routes: Map<string, Handler>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let space: Space;
  let title: string;
  let revision: number;

  beforeEach(() => {
    FakeSocket.reset();
    useSafeMode.setState({ active: false });
    useBlackboardAvailability.setState({ available: true });
    useDesktopMode.setState({ mode: "blackboard", previousMode: null, _hydrated: true });
    space = { home: VIEW_ID, views: [VIEW_ID], theme: { preset: "paper" }, composer: STYLED };
    title = "Today";
    revision = 3;
    routes = new Map<string, Handler>([
      ["GET /api/blackboard/space", () => respond({ space, revision: 7 })],
      [`GET /api/blackboard/views/${VIEW_ID}`, () => {
        const view = sampleView();
        view.root.children[0]!.props = { text: title, variant: "title" };
        return respond({ view, revision });
      }],
      [`GET /api/blackboard/views/${VIEW_ID}/versions?limit=50`, () => respond(VERSIONS)],
      ["POST /api/blackboard/compose", () => respond({ turnId: TURN_ID }, 202)],
    ]);
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${String(url).replace("http://gateway", "")}`;
      const handler = routes.get(key);
      return handler ? handler(init) : respond({ error: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("WebSocket", FakeSocket);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function surface() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const utils = render(
      <QueryClientProvider client={client}>
        <BlackboardSurface gatewayUrl="http://gateway" />
      </QueryClientProvider>,
    );
    await screen.findByText(title);
    await waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(0));
    act(() => FakeSocket.latest().accept());
    return utils;
  }

  const calls = (key: string) => fetchMock.mock.calls.filter(([url, init]) => `${(init as RequestInit | undefined)?.method ?? "GET"} ${String(url).replace("http://gateway", "")}` === key);

  async function finishTurn() {
    fireEvent.change(screen.getByRole("textbox", { name: /tell matrix/i }), { target: { value: "call it Tomorrow" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(calls("POST /api/blackboard/compose")).toHaveLength(1));
    title = "Tomorrow";
    revision = 4;
    act(() => FakeSocket.latest().emit({ type: "compose.done", turnId: TURN_ID, viewId: VIEW_ID, revision: 4, summary: "Renamed the title" }));
    await screen.findByText("Tomorrow");
  }

  async function openSystemMenu() {
    fireEvent.pointerDown(screen.getByRole("button", { name: "System" }), { button: 0, ctrlKey: false });
    return screen.findByRole("menu");
  }

  describe("undo", () => {
    it("restores the revision before the turn, then reloads the board", async () => {
      routes.set(`POST /api/blackboard/views/${VIEW_ID}/restore`, () => {
        title = "Today";
        revision = 5;
        return respond({ revision: 5 });
      });
      await surface();
      await finishTurn();
      fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
      await screen.findByText("Today");
      const [restore] = calls(`POST /api/blackboard/views/${VIEW_ID}/restore`);
      expect(JSON.parse(String((restore![1] as RequestInit).body))).toEqual({ revision: 3, mutationId: expect.stringMatching(/^m_[a-f0-9]{32}$/) });
      expect(await screen.findByText("Undone")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    });

    it("keeps the board as it is when the gateway refuses, and points to Versions", async () => {
      routes.set(`POST /api/blackboard/views/${VIEW_ID}/restore`, () => respond({ error: "pg: deadlock on blackboard_view" }, 500));
      await surface();
      await finishTurn();
      fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
      expect(await screen.findByText(/could not undo that\. open versions/i)).toBeTruthy();
      expect(screen.getByText("Tomorrow")).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/pg:|deadlock/);
    });

    it("writes the earlier theme and composer back when the turn changed the space", async () => {
      routes.set("PATCH /api/blackboard/space", () => respond({ revision: 9 }));
      await surface();
      fireEvent.change(screen.getByRole("textbox", { name: /tell matrix/i }), { target: { value: "make it ember" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(calls("POST /api/blackboard/compose")).toHaveLength(1));
      const earlier = space;
      space = { ...space, theme: { preset: "ember" } };
      act(() => {
        FakeSocket.latest().emit({ type: "space.patched", revision: 8 });
        FakeSocket.latest().emit({ type: "compose.done", turnId: TURN_ID, viewId: VIEW_ID, revision: null, summary: "Ember theme" });
      });
      await waitFor(() => expect(document.querySelector("[data-blackboard-theme]")?.getAttribute("data-blackboard-theme")).toBe("ember"));
      fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
      await waitFor(() => expect(calls("PATCH /api/blackboard/space")).toHaveLength(1));
      const body = JSON.parse(String((calls("PATCH /api/blackboard/space")[0]![1] as RequestInit).body));
      expect(body).toEqual({ baseRevision: 7, mutationId: expect.any(String), patch: { theme: earlier.theme, composer: earlier.composer } });
      expect(calls(`POST /api/blackboard/views/${VIEW_ID}/restore`)).toHaveLength(0);
    });
  });

  describe("Versions", () => {
    it("opens from the system button and restores the picked revision as a new one", async () => {
      routes.set(`POST /api/blackboard/views/${VIEW_ID}/restore`, () => {
        title = "First draft";
        revision = 4;
        return respond({ revision: 4 });
      });
      await surface();
      fireEvent.click(within(await openSystemMenu()).getByRole("menuitem", { name: "Versions" }));
      const panel = await screen.findByRole("dialog", { name: "Versions" });
      expect(await within(panel).findByText("Renamed the title")).toBeTruthy();
      expect(within(panel).getByText("Current")).toBeTruthy();
      fireEvent.click(within(panel).getByRole("button", { name: "Restore: Added a figure" }));
      await screen.findByText("First draft");
      expect(JSON.parse(String((calls(`POST /api/blackboard/views/${VIEW_ID}/restore`)[0]![1] as RequestInit).body))).toMatchObject({ revision: 2 });
      await waitFor(() => expect(calls(`GET /api/blackboard/views/${VIEW_ID}/versions?limit=50`).length).toBeGreaterThan(1));
    });

    it("keeps the list and the board when a restore fails", async () => {
      routes.set(`POST /api/blackboard/views/${VIEW_ID}/restore`, () => respond({ error: "/home/matrix secret" }, 500));
      await surface();
      fireEvent.click(within(await openSystemMenu()).getByRole("menuitem", { name: "Versions" }));
      const panel = await screen.findByRole("dialog", { name: "Versions" });
      fireEvent.click(await within(panel).findByRole("button", { name: "Restore: Created" }));
      expect(await within(panel).findByRole("alert")).toHaveProperty("textContent", "Matrix could not restore that version. Your view is unchanged.");
      expect(within(panel).getByText("Added a figure")).toBeTruthy();
      expect(screen.getByText("Today")).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/home\/matrix/);
    });
  });

  describe("Conversation", () => {
    it("opens from the system button and shows, oldest first and in full, what the owner asked and what Matrix did", async () => {
      const long = `You're on the Apps and notes view. ${"Your apps are still there. ".repeat(12)}That is what happened.`;
      routes.set(`GET /api/blackboard/compose/history?viewId=${VIEW_ID}&limit=50`, () => respond({ turns: [
        { id: "turn_b", viewId: VIEW_ID, prompt: "What happened?", outcome: long, status: "done", at: "2026-12-16T10:05:00.000Z" },
        { id: "turn_a", viewId: VIEW_ID, prompt: "Make the icons minimal", outcome: "Matrix could not finish that change.", status: "failed", at: "2026-12-16T10:00:00.000Z" },
      ] }));
      await surface();
      fireEvent.click(within(await openSystemMenu()).getByRole("menuitem", { name: "Conversation" }));
      const panel = await screen.findByRole("dialog", { name: "Conversation" });
      expect(await within(panel).findByText(long)).toBeTruthy();
      const asked = within(panel).getAllByText(/^(Make the icons minimal|What happened\?)$/).map((node) => node.textContent);
      expect(asked).toEqual(["Make the icons minimal", "What happened?"]);
      fireEvent.click(within(panel).getByRole("button", { name: "Close conversation" }));
      expect(screen.queryByRole("dialog", { name: "Conversation" })).toBeNull();
    });

    it("shows a long reply in full instead of cutting it off", async () => {
      const reply = `I can see your apps. ${"They are all still installed. ".repeat(8)}Nothing was deleted.`;
      await surface();
      fireEvent.change(screen.getByRole("textbox", { name: /tell matrix/i }), { target: { value: "what happened?" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(calls("POST /api/blackboard/compose")).toHaveLength(1));
      act(() => FakeSocket.latest().emit({ type: "compose.done", turnId: TURN_ID, viewId: VIEW_ID, revision: null, summary: reply }));
      expect(await screen.findByText(reply)).toBeTruthy();
    });
  });

  describe("safe mode", () => {
    it("draws the default theme and composer from the fixed shortcut, and leaves on request", async () => {
      const { container } = await surface();
      const theme = () => container.querySelector("[data-blackboard-theme]")!.getAttribute("data-blackboard-theme");
      expect(theme()).toBe("paper");
      expect(container.querySelector(".bb-pill")!.getAttribute("data-shape")).toBe("square");

      fireEvent.keyDown(screen.getByRole("textbox", { name: /tell matrix/i }), { code: "KeyS", key: "s", ctrlKey: true, altKey: true });
      expect(theme()).toBe("night");
      expect(container.querySelector(".bb-pill")!.hasAttribute("data-shape")).toBe(false);
      expect(container.querySelector(".bb-dock")!.hasAttribute("data-orb")).toBe(false);
      expect(container.querySelector("[data-host-surface='safe-mode']")!.textContent).toMatch(/safe mode/i);

      fireEvent.click(screen.getByRole("button", { name: "Leave safe mode" }));
      expect(theme()).toBe("paper");
    });

    it("is always in the system button's menu", async () => {
      await surface();
      fireEvent.click(within(await openSystemMenu()).getByRole("menuitem", { name: /^safe mode/i }));
      expect(useSafeMode.getState().active).toBe(true);
    });

    it("leaves out every owner-made block and keeps the rest", () => {
      const view = sampleView();
      view.root.children.push({ id: "n_clock", type: "owner.radial_clock", props: {} } as never);
      const safe = safeModeView(view as never)!;
      expect(safe.root.children!.map((node) => node.id)).toEqual(["n_title", "n_first", "n_second"]);
      expect(safeModeView({ ...view, root: { id: "n_root", type: "owner.board" } } as never)!.root).toEqual({ id: "n_root", type: "layout.stack", children: [] });
    });

    it("starts from a long press on the orb, which does not open the composer", () => {
      vi.useFakeTimers();
      render(
        <BlockThemeProvider theme={{ preset: "night" }}>
          <HostLayer settings={{ ...STYLED, rest: "orb" }} empty={false} phase={{ kind: "idle" }} onSubmit={vi.fn()} />
        </BlockThemeProvider>,
        { wrapper: WebBlackboardHost },
      );
      const orb = screen.getByRole("button", { name: /talk to your matrix/i });
      fireEvent.pointerDown(orb);
      act(() => vi.advanceTimersByTime(300));
      fireEvent.pointerUp(orb);
      expect(useSafeMode.getState().active).toBe(false);
      fireEvent.pointerDown(orb);
      act(() => vi.advanceTimersByTime(750));
      fireEvent.pointerUp(orb);
      fireEvent.click(orb);
      expect(useSafeMode.getState().active).toBe(true);
      expect(screen.queryByRole("textbox", { name: /tell matrix/i })).toBeNull();
    });
  });

  describe("rung 1: composer style and theme", () => {
    it.each(["bottom-left", "bottom-right", "top-center", "center", "left", "right"] as const)("moves the composer to %s", (anchor) => {
      const { container } = render(
        <HostLayer settings={{ ...STYLED, style: { anchor, orb: "ivory", shape: "round", size: "sm" } }} empty={false} phase={{ kind: "idle" }} onSubmit={vi.fn()} />,
        { wrapper: WebBlackboardHost },
      );
      const dock = container.querySelector(".bb-dock")!;
      expect(dock.getAttribute("data-anchor")).toBe(anchor);
      expect(dock.getAttribute("data-orb")).toBe("ivory");
      expect(container.querySelector(".bb-pill")!.getAttribute("data-shape")).toBe("round");
      expect(container.querySelector(".bb-pill")!.getAttribute("data-size")).toBe("sm");
    });

    it("applies a theme change as soon as the gateway announces it", async () => {
      const { container } = await surface();
      space = { ...space, theme: { preset: "grove" }, composer: { ...STYLED, style: { anchor: "right" } } };
      act(() => FakeSocket.latest().emit({ type: "space.patched", revision: 8 }));
      await waitFor(() => expect(container.querySelector("[data-blackboard-theme]")!.getAttribute("data-blackboard-theme")).toBe("grove"));
      expect(container.querySelector(".bb-dock")!.getAttribute("data-anchor")).toBe("right");
    });
  });

  describe("permission prompts", () => {
    it("words the risk from the host's own scope list and answers only on the owner's press", async () => {
      const { container } = await surface();
      const socket = FakeSocket.latest();
      act(() => socket.emit({ type: "trust.request", request: { kind: "permission", id: "tr_0123456789abcdef", view: "Agents", scope: "agents.run" } }));
      const prompt = await screen.findByRole("alertdialog");
      expect(prompt.textContent).toContain("Allow Agents to");
      expect(prompt.textContent).toContain(APP_OS_SCOPES["agents.run"].warning);
      expect(container.querySelector("[data-blackboard-views]")!.hasAttribute("inert")).toBe(true);
      expect(document.activeElement?.textContent).toBe("Deny");
      expect(socket.sent.filter((frame: any) => frame.type === "trust.answer")).toEqual([]);

      fireEvent.click(within(prompt).getByRole("button", { name: "Allow for this view" }));
      expect(socket.sent).toContainEqual({ type: "trust.answer", id: "tr_0123456789abcdef", answer: { kind: "permission", decision: "approve" } });
      // The prompt closes when the gateway resolves it, not on the press.
      expect(screen.getByRole("alertdialog")).toBeTruthy();
      act(() => socket.emit({ type: "trust.resolved", id: "tr_0123456789abcdef", outcome: "approved" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    });

    it("drops a permission prompt for a scope the host does not know", async () => {
      await surface();
      act(() => FakeSocket.latest().emit({ type: "trust.request", request: { kind: "permission", id: "tr_0123456789abcdef", view: "X", scope: "everything" } }));
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
  });
});


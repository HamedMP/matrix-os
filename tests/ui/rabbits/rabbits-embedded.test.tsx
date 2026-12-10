// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HatchDraftSchema, MATRIX_RABBIT_ID, MATRIX_RABBIT_LOOK, RabbitProfileSchema, RabbitSummarySchema, type RabbitSummary } from "../../../packages/contracts/src/rabbits/index.js";
import { RabbitsHome } from "../../../packages/ui/src/rabbits/RabbitsHome.js";
import { RabbitsClientError, type RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { rabbitInventoryCount, useRabbitsInventorySource, type RabbitSlice } from "../../../packages/ui/src/rabbits/use-rabbits.js";

// User outcome (3c.1): the Agents tab shows one Rabbits gallery and a truthful count from ONE inventory subscription.
// Faults caught: a second fetch per mount, a duplicate Rabbits navigation inside Agents, a count that hides failures.

const now = new Date().toISOString();
const rabbit = (overrides: Partial<RabbitSummary>): RabbitSummary => RabbitSummarySchema.parse({
  rabbitId: "bot_0123456789abcdef", handle: "pixel", name: "Pixel", career: "Assistant", isMatrixRabbit: false, scope: "personal",
  look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" }, status: { state: "idle", asOf: now },
  home: { computerId: null, label: "Main", kind: "matrix" }, today: { kind: "unknown" }, revision: 2, createdAt: now, updatedAt: now, ...overrides,
});
const theRabbit = rabbit({ rabbitId: MATRIX_RABBIT_ID, handle: "the-rabbit", name: "The rabbit", isMatrixRabbit: true, look: MATRIX_RABBIT_LOOK });
const pixel = rabbit({});

function client(list: RabbitsClient["list"] = async () => ({ rabbits: [theRabbit, pixel], nextCursor: null, asOf: now })) {
  return { list: vi.fn(list), warrens: { list: vi.fn(async () => []) }, templates: vi.fn(async () => []) } as unknown as RabbitsClient & { list: ReturnType<typeof vi.fn> };
}

afterEach(() => { cleanup(); });

const slice = (overrides: Partial<RabbitSlice>): RabbitSlice => ({
  computerId: "main", label: "Main", state: "ready", rabbits: [], asOf: now, stale: false, ...overrides,
});
const inventory = (slices: RabbitSlice[]) => ({ slices, rabbits: slices.flatMap((entry) => entry.rabbits.map((row) => ({ ...row, computerId: entry.computerId }))), refresh: () => undefined });

describe("rabbitInventoryCount (Agents badge)", () => {
  it("is loading before any computer answers", () => {
    expect(rabbitInventoryCount(inventory([slice({ state: "loading", asOf: null })]))).toEqual({ state: "loading", count: 0 });
  });

  it("counts every visible row when all computers answered", () => {
    expect(rabbitInventoryCount(inventory([slice({ rabbits: [theRabbit, pixel] })]))).toEqual({ state: "ready", count: 2 });
  });

  it("is partial when one computer failed or is stale, counting the rows it has", () => {
    const failed = slice({ computerId: "build", state: "error", error: "unavailable", asOf: null });
    expect(rabbitInventoryCount(inventory([slice({ rabbits: [pixel] }), failed]))).toEqual({ state: "partial", count: 1 });
    expect(rabbitInventoryCount(inventory([slice({ rabbits: [pixel], stale: true, error: "unavailable" })]))).toEqual({ state: "partial", count: 1 });
  });

  it("is unavailable when no computer answered and nothing is known, never a confident zero", () => {
    expect(rabbitInventoryCount(inventory([slice({ state: "error", error: "unavailable", asOf: null })]))).toEqual({ state: "unavailable", count: 0 });
    expect(rabbitInventoryCount(inventory([]))).toEqual({ state: "unavailable", count: 0 });
  });
});

describe("Agents Rabbits tab (3d.1, live Figma 3043:6398)", () => {
  const template = (templateId: string, group: string, name: string) => ({ templateId, group, name, description: `${name} does its job`, trigger: "Manual",
    icon: "mail", technical: false, look: { colour: "sky", ears: "up", eyes: "pill", accessory: "none" } });
  it("shows compact cards under the host's header and the first four templates, each opening Hatch", async () => {
    const templates = vi.fn(async () => [template("inbox-triage", "everyday", "Inbox triage"), template("pr-reviewer", "coding", "PR reviewer"),
      template("standup", "planning", "Standup writer"), template("topic-watcher", "ops", "Topic watcher"), template("fifth", "ops", "Fifth")]);
    const main = Object.assign(client(), { templates, hatchDrafts: { list: vi.fn(async () => []) } });
    const view = render(<RabbitsHome computers={[{ id: "main", label: "Main", client: main }]} navigation="none" />);
    const card = (await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ })).closest("article")!;
    expect(card.className).toBe("matrix-rabbit-compact");
    expect(card.textContent).toContain("Main");
    // Agents owns the header: no second "Your rabbits" title inside the tab.
    expect(view.container.querySelector(".matrix-rabbits-gallery .matrix-rabbits-header")).toBeNull();
    const strip = await screen.findByRole("region", { name: "Start from a template" });
    expect([...strip.querySelectorAll(".matrix-rabbit-template-strip-name")].map((name) => name.textContent))
      .toEqual(["Inbox triage", "PR reviewer", "Standup writer", "Topic watcher"]);
    fireEvent.click(screen.getByRole("button", { name: /^PR reviewer:/ }));
    await waitFor(() => expect(view.container.querySelector(".matrix-rabbit-template-strip")).toBeNull());
  });

  it("keeps the full R.1 cards and header in the Rabbits app", async () => {
    const view = render(<RabbitsHome computers={[{ id: "main", label: "Main", client: client() }]} />);
    const card = (await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ })).closest("article")!;
    expect(card.className).toBe("matrix-rabbit-card");
    expect(view.container.querySelector(".matrix-rabbits-gallery .matrix-rabbits-header h1")?.textContent).toBe("Your rabbits");
    expect(screen.queryByRole("region", { name: "Start from a template" })).toBeNull();
  });

  it("keeps the selected template metadata when its catalog refresh fails in Hatch", async () => {
    const selected = { ...template("pr-reviewer", "coding", "PR reviewer"), trigger: "When a pull request opens" };
    const templates = vi.fn(async () => [selected]).mockResolvedValueOnce([selected]).mockRejectedValueOnce(new RabbitsClientError("unavailable"));
    const draft = HatchDraftSchema.parse({ draftId: "hdr_0123456789abcdef", templateId: selected.templateId, source: "template",
      step: "purpose", payload: { name: "PR reviewer" }, revision: 1, createdAt: now, updatedAt: now, expiresAt: now, hatchedRabbitId: null });
    const main = Object.assign(client(), { templates, drafts: { list: vi.fn(async () => [draft]) } });
    render(<RabbitsHome computers={[{ id: "main", label: "Main", client: main }]} navigation="none" />);

    fireEvent.click(await screen.findByRole("button", { name: /^PR reviewer:/ }));
    expect(await screen.findByText("When a pull request opens")).toBeTruthy();
    expect(screen.getByText("Off")).toBeTruthy();
    expect(templates).toHaveBeenCalledTimes(2);
  });
});

describe("Studio presentation uses the shared Studio primitives (UI review P2-2)", () => {
  it("renders SidebarSearch, IconButton and studio-tone buttons in Studio, generic controls elsewhere", async () => {
    const computers = [{ id: "main", label: "Main", client: Object.assign(client(), { templates: vi.fn(async () => []) }) }];
    const studio = render(<RabbitsHome computers={computers} studio />);
    await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ });
    expect(studio.container.querySelector(".st-sidebar-search input")).toBeTruthy();
    expect(studio.container.querySelector('.st-icon-btn[aria-label="Rabbit views"]')).toBeTruthy();
    expect([...studio.container.querySelectorAll(".matrix-rabbits-header .st-btn")].map((button) => button.textContent)).toEqual(["Templates", "New rabbit"]);
    studio.unmount();
    const web = render(<RabbitsHome computers={computers} />);
    await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ });
    expect(web.container.querySelector(".st-sidebar-search")).toBeNull();
    expect(web.container.querySelector(".st-btn")).toBeNull();
  });
});

describe("Retire inside Agents (Codex r6 P1-6)", () => {
  it("keeps the 5 s Undo through an Agents tab switch, and the badge counts what the gallery shows", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const main = Object.assign(client(), { archive: vi.fn(async () => undefined) });
      const computers = [{ id: "main", label: "Main", client: main }];
      const hook = renderHook(() => useRabbitsInventorySource(computers));
      await waitFor(() => expect(hook.result.current.inventory.rabbits).toHaveLength(2));
      const gallery = render(<RabbitsHome computers={computers} source={hook.result.current} navigation="none" />);
      fireEvent.contextMenu((await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ })).closest("article")!);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Retire" }));
      await waitFor(() => expect(rabbitInventoryCount(hook.result.current.inventory).count).toBe(1));
      // Switching to another Agents tab unmounts the gallery; the retire stays undoable and unsent.
      gallery.unmount();
      await act(async () => { await Promise.resolve(); });
      expect(main.archive).not.toHaveBeenCalled();
      expect(hook.result.current.retire.toast?.label).toBe("Pixel");
      act(() => { hook.result.current.retire.undo(hook.result.current.retire.toast!.key); });
      await waitFor(() => expect(rabbitInventoryCount(hook.result.current.inventory).count).toBe(2));
      act(() => { vi.advanceTimersByTime(6_000); });
      expect(main.archive).not.toHaveBeenCalled();
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a computer added to the source (Codex r6 P1-7)", () => {
  it("counts as loading until it answers, so the badge never claims a complete count early", async () => {
    const first = client();
    let answer!: (value: Awaited<ReturnType<RabbitsClient["list"]>>) => void;
    const second = client(() => new Promise((resolve) => { answer = resolve; }));
    const one = [{ id: "main", label: "Main", client: first }];
    const two = [...one, { id: "build", label: "build-server", client: second }];
    const hook = renderHook(({ computers }) => useRabbitsInventorySource(computers), { initialProps: { computers: one } });
    await waitFor(() => expect(rabbitInventoryCount(hook.result.current.inventory)).toEqual({ state: "ready", count: 2 }));
    hook.rerender({ computers: two });
    await waitFor(() => expect(second.list).toHaveBeenCalled());
    expect(rabbitInventoryCount(hook.result.current.inventory).state).toBe("partial");
    answer({ rabbits: [rabbit({ rabbitId: "bot_00000000000000aa", handle: "medic", name: "Medic" })], nextCursor: null, asOf: now });
    await waitFor(() => expect(rabbitInventoryCount(hook.result.current.inventory)).toEqual({ state: "ready", count: 3 }));
    hook.unmount();
  });
});

describe("embedded gallery inside Agents (3c.1)", () => {
  it("renders from the host's inventory without a second subscription and without the Rabbits navigation", async () => {
    const main = client();
    const computers = [{ id: "main", label: "Main", client: main }];
    const hook = renderHook(() => useRabbitsInventorySource(computers));
    await waitFor(() => expect(hook.result.current.inventory.rabbits).toHaveLength(2));
    const fetchesBefore = main.list.mock.calls.length;

    render(<RabbitsHome computers={computers} source={hook.result.current} navigation="none" />);

    expect(await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeTruthy();
    expect(main.list.mock.calls.length).toBe(fetchesBefore);
    expect(screen.queryByRole("searchbox", { name: "Search rabbits" })).toBeNull();
    expect(screen.queryByRole("heading", { name: /Warrens/i })).toBeNull();
    hook.unmount();
  });

  it("opens a profile in place and returns to the embedded gallery with its own Back", async () => {
    const main = Object.assign(client(), {
      profile: vi.fn(async () => RabbitProfileSchema.parse({
        ...pixel, pronouns: null, purpose: null, aspirations: [], traitChips: [], autonomy: "ask_risky", actionOverrides: {}, pausedUntil: null,
        sliders: { careful_bold: 50, concise_thorough: 50, asks_does: 50, formal_casual: 50 },
      })),
      memory: { list: vi.fn(async () => []) },
      lifeEvents: vi.fn(async () => []),
      skills: vi.fn(async () => []),
      needsYou: vi.fn(async () => []),
    });
    const computers = [{ id: "main", label: "Main", client: main }];
    const hook = renderHook(() => useRabbitsInventorySource(computers));
    await waitFor(() => expect(hook.result.current.inventory.rabbits).toHaveLength(2));
    render(<RabbitsHome computers={computers} source={hook.result.current} navigation="none" />);
    fireEvent.click(await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Back/ }));
    expect(await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeTruthy();
    expect(screen.queryByRole("searchbox", { name: "Search rabbits" })).toBeNull();
    hook.unmount();
  });

  it("keeps a failed computer's error visible in the embedded gallery", async () => {
    const down = client(async () => { throw new RabbitsClientError("unavailable"); });
    const computers = [{ id: "main", label: "Main", client: down }];
    const hook = renderHook(() => useRabbitsInventorySource(computers));
    await waitFor(() => expect(hook.result.current.inventory.slices[0]?.state).toBe("error"));
    render(<RabbitsHome computers={computers} source={hook.result.current} navigation="none" />);
    expect(await screen.findByRole("button", { name: /Try again|Retry/ })).toBeTruthy();
    expect(rabbitInventoryCount(hook.result.current.inventory).state).toBe("unavailable");
    hook.unmount();
  });
});

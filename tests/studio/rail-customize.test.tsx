// @vitest-environment jsdom
// Outcome: More opens "Customize the rail" (Figma section 91 `3453:239320`). The owner pins, unpins,
// reorders and resets rail items; Studio and Settings show a lock and cannot change; the rail
// follows at once, and a failed save puts the item back and says so.
// Faults detected: More inert, a locked item offered a switch, a toggle that does not reach the
// rail, a write that loses the edit on a revision conflict, a failed write that leaves the
// optimistic state in place silently, a stale account's late response overwriting the new one.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_STUDIO_RAIL_PREFS, type StudioRailPrefsV1, type StudioRailSetInput } from "@matrix-os/contracts/studio";
import {
  createSdkRailPreferencesSource, Rail, railItems, registerRailItem, registerStudioBuiltins, STUDIO_RAIL_ICONS, useRailPreferences, type RailPreferencesSource,
} from "@matrix-os/ui/studio";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  registerStudioBuiltins();
  for (const id of ["agents", "team", "rabbits", "brain", "schedules"] as const) {
    registerRailItem({ id, label: id[0]!.toUpperCase() + id.slice(1), icon: STUDIO_RAIL_ICONS[id] });
  }
});
afterEach(() => {
  cleanup();
  railItems.clear();
});

const allOn = () => true;

function memorySource(initial: StudioRailPrefsV1 = DEFAULT_STUDIO_RAIL_PREFS) {
  let row = initial;
  const listeners = new Set<() => void>();
  const writes: StudioRailSetInput[] = [];
  const source: RailPreferencesSource & { writes: StudioRailSetInput[]; bump(next: Partial<StudioRailPrefsV1>): void; failNext?: "conflict" | "failed" } = {
    writes,
    async get() { return row; },
    async set(input) {
      writes.push(input);
      if (source.failNext) {
        const reason = source.failNext;
        source.failNext = undefined;
        return { ok: false, reason };
      }
      if (input.baseRevision !== row.revision) return { ok: false, reason: "conflict" };
      row = { version: 1, order: input.order, hidden: input.hidden, revision: row.revision + 1 };
      return { ok: true, prefs: row };
    },
    subscribe(onInvalidate) {
      listeners.add(onInvalidate);
      queueMicrotask(onInvalidate);
      return () => listeners.delete(onInvalidate);
    },
    bump(next) {
      row = { ...row, ...next, revision: row.revision + 1 };
      for (const listener of listeners) listener();
    },
  };
  return source;
}

function Host({ source }: { source: RailPreferencesSource | null }) {
  const customize = useRailPreferences(source);
  return <Rail activeId="studio" isFlagOn={allOn} onSelect={() => undefined} customize={customize} />;
}

const railLabels = () => within(screen.getByRole("navigation", { name: "Studio" }))
  .getAllByRole("button").map((button) => button.getAttribute("aria-label"));

async function openPicker() {
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  return screen.findByRole("dialog", { name: "Customize the rail" });
}

// Fault (WS-12 via t1jb, Figma 3e.5): the active item was not on the rail (Tasks is not pinned), so nothing on the
// rail looked selected, or the previous item stayed lit. More is lit for any registered item that is not pinned.
describe("an active item that is not on the rail", () => {
  it("lights More, with and without the Customize picker; a pinned item lights itself", () => {
    registerRailItem({ id: "tasks", label: "Tasks", icon: STUDIO_RAIL_ICONS.schedules, defaultHidden: true });
    const { rerender } = render(<Rail activeId="tasks" onSelect={vi.fn()} isFlagOn={allOn} />);
    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("button", { name: "Tasks" })).toBeNull();
    const customize = { prefs: DEFAULT_STUDIO_RAIL_PREFS, ready: true, error: null, edit: vi.fn(), dismissError: vi.fn() };
    rerender(<Rail activeId="tasks" onSelect={vi.fn()} isFlagOn={allOn} customize={customize} />);
    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute("aria-current", "page");
    rerender(<Rail activeId="schedules" onSelect={vi.fn()} isFlagOn={allOn} customize={customize} />);
    expect(screen.getByRole("button", { name: "Schedules" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "More" })).not.toHaveAttribute("aria-current");
  });
});

describe("Customize the rail", () => {
  it("More opens the picker with Pinned and Not pinned groups; Studio and Settings are locked", async () => {
    render(<Host source={memorySource()} />);
    const picker = await openPicker();
    expect(within(picker).getByText("Pinned")).toBeInTheDocument();
    expect(within(picker).getByText("Drag to reorder")).toBeInTheDocument();
    expect(within(picker).getByLabelText("Studio is always pinned")).toBeInTheDocument();
    expect(within(picker).getByLabelText("Settings is always pinned")).toBeInTheDocument();
    expect(within(picker).queryByRole("switch", { name: "Studio" })).toBeNull();
    expect(within(picker).queryByRole("switch", { name: "Settings" })).toBeNull();
    expect(within(picker).queryByText("More")).toBeNull();
  });

  it("unpinning an item removes it from the rail at once and saves against the read revision", async () => {
    const source = memorySource({ version: 1, order: [], hidden: [], revision: 4 });
    render(<Host source={source} />);
    const picker = await openPicker();
    await waitFor(() => expect(within(picker).getByRole("switch", { name: "Apps" })).toBeEnabled());
    fireEvent.click(within(picker).getByRole("switch", { name: "Apps" }));
    expect(railLabels()).not.toContain("Apps");
    await waitFor(() => expect(source.writes).toEqual([{ order: [], hidden: ["apps"], baseRevision: 4 }]));
    expect(within(picker).getByText("Not pinned")).toBeInTheDocument();
  });

  it("on a revision conflict rereads, reapplies the one change and retries once", async () => {
    const source = memorySource({ version: 1, order: [], hidden: [], revision: 1 });
    render(<Host source={source} />);
    const picker = await openPicker();
    await waitFor(() => expect(within(picker).getByRole("switch", { name: "Apps" })).toBeEnabled());
    source.failNext = "conflict";
    fireEvent.click(within(picker).getByRole("switch", { name: "Apps" }));
    await waitFor(() => expect(source.writes).toHaveLength(2));
    expect(source.writes[1]).toEqual({ order: [], hidden: ["apps"], baseRevision: 1 });
    expect(railLabels()).not.toContain("Apps");
  });

  it("a failed save puts the item back and says so", async () => {
    const source = memorySource();
    render(<Host source={source} />);
    const picker = await openPicker();
    await waitFor(() => expect(within(picker).getByRole("switch", { name: "Apps" })).toBeEnabled());
    source.failNext = "failed";
    fireEvent.click(within(picker).getByRole("switch", { name: "Apps" }));
    expect(await within(picker).findByRole("alert")).toHaveTextContent("Couldn't save the rail. Try again.");
    expect(railLabels()).toContain("Apps");
  });

  it("another device's committed change reaches this rail without a reload", async () => {
    const source = memorySource();
    render(<Host source={source} />);
    await waitFor(() => expect(railLabels()).toContain("Brain"));
    act(() => source.bump({ hidden: ["brain"] }));
    await waitFor(() => expect(railLabels()).not.toContain("Brain"));
  });

  it("Alt+Arrow moves a pinned item, and Reset restores the default order", async () => {
    const source = memorySource();
    render(<Host source={source} />);
    const picker = await openPicker();
    await waitFor(() => expect(within(picker).getByRole("switch", { name: "Apps" })).toBeEnabled());
    fireEvent.keyDown(within(picker).getByRole("listitem", { name: "Apps" }), { key: "ArrowUp", altKey: true });
    await waitFor(() => expect(source.writes.at(-1)?.order.slice(-2)).toEqual(["apps", "schedules"]));
    const labels = railLabels();
    expect(labels.indexOf("Apps")).toBeLessThan(labels.indexOf("Schedules"));
    fireEvent.click(within(picker).getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(source.writes.at(-1)).toMatchObject({ order: [], hidden: [] }));
  });

  it("an account switch discards the previous account's late answer", async () => {
    let resolveOld: (prefs: StudioRailPrefsV1) => void = () => undefined;
    const old: RailPreferencesSource = {
      get: () => new Promise((resolve) => { resolveOld = resolve; }),
      set: vi.fn(),
      subscribe(onInvalidate) { queueMicrotask(onInvalidate); return () => undefined; },
    };
    const next = memorySource({ version: 1, order: [], hidden: ["team"], revision: 2 });
    const { rerender } = render(<Host source={old} />);
    rerender(<Host source={next} />);
    await waitFor(() => expect(railLabels()).not.toContain("Team"));
    act(() => resolveOld({ version: 1, order: [], hidden: ["agents"], revision: 9 }));
    await Promise.resolve();
    expect(railLabels()).toContain("Agents");
    expect(railLabels()).not.toContain("Team");
  });

  it("over the root SDK, a conflict error becomes a conflict and the window regaining focus rereads", async () => {
    const target = new EventTarget() as never;
    const client = {
      studio: { rail: {
        get: vi.fn(async () => ({ version: 1, order: [], hidden: [], revision: 3 })),
        set: vi.fn(async () => { throw Object.assign(new Error("Conflict"), { code: "conflict" }); }),
      } },
    };
    const source = createSdkRailPreferencesSource(client, { target });
    expect(await source.set({ order: [], hidden: [], baseRevision: 1 })).toEqual({ ok: false, reason: "conflict" });
    const onInvalidate = vi.fn();
    const stop = source.subscribe(onInvalidate);
    await Promise.resolve();
    expect(onInvalidate).toHaveBeenCalledTimes(1);
    (target as EventTarget).dispatchEvent(new Event("focus"));
    expect(onInvalidate).toHaveBeenCalledTimes(2);
    stop();
    (target as EventTarget).dispatchEvent(new Event("focus"));
    expect(onInvalidate).toHaveBeenCalledTimes(2);
  });

  it("signed out, More shows the defaults and offers no picker", () => {
    render(<Host source={null} />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("dialog", { name: "Customize the rail" })).toBeNull();
  });
});

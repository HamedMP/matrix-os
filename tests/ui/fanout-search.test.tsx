// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TerminalSearchResult } from "@matrix-os/contracts/terminal-search";
import { terminalSearchHeader } from "@matrix-os/contracts/terminal-search";
import { fanoutSearch, QuickTerminalSearch, type SearchComputer } from "../../packages/ui/src/terminal-search";

afterEach(() => { cleanup(); vi.useRealTimers(); });

function hit(name: string, n: number, line: string) {
  return {
    entry: {
      ref: { workspaceId: `tws_${"0".repeat(32)}`, tabId: `tt_${String(n).padStart(32, "0")}` },
      name, space: "main", number: n, localAddress: `main/${n}`, status: "blocked" as const,
      statusAt: "2026-12-08T01:56:00.000Z", cwd: "", updatedAt: "2026-12-08T01:56:00.000Z",
    },
    lineNumber: 4, line, before: [], after: [],
  };
}
const result = (hits: ReturnType<typeof hit>[]): TerminalSearchResult => ({ hits, nextCursor: null, searchedTerminals: 2, partial: false, observedAt: "2026-12-08T02:00:00.000Z" });
const computer = (slug: string, label: string, search: SearchComputer["search"]): SearchComputer => ({ slug, label, search });

describe("search header", () => {
  it('reads "<N> matches · <M> computers", adds "Searched 3 of 4 computers" only when one was skipped', () => {
    expect(terminalSearchHeader({ matches: 4, searched: 3, total: 3 })).toBe("4 matches · 3 computers");
    expect(terminalSearchHeader({ matches: 4, searched: 3, total: 4 })).toBe("4 matches · 3 computers · Searched 3 of 4 computers");
  });

  it('"No matches" only when ≥1 computer searched, else "No computers reachable · Retry"', () => {
    expect(terminalSearchHeader({ matches: 0, searched: 2, total: 2 })).toBe("No matches");
    expect(terminalSearchHeader({ matches: 0, searched: 0, total: 2 })).toBe("No computers reachable · Retry");
  });
});

describe("fan-out search", () => {
  it("per-computer 2s timeout yields partial results; a failed computer never blanks the others", async () => {
    const computers = [
      computer("main", "Main computer", async () => result([hit("deploy", 1, "deploy ok")])),
      computer("slow", "build-server", () => new Promise(() => undefined)),
      computer("down", "office-box", async () => { throw new Error("offline"); }),
    ];
    const started = Date.now();
    const out = await fanoutSearch(computers, "deploy", new AbortController().signal, 200);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(out.groups.map((group) => group.computer.slug)).toEqual(["main"]);
    expect(out.unreachable.sort()).toEqual(["down", "slow"]);
    expect(out.header).toBe("1 match · 1 computer · Searched 1 of 3 computers");
  });

  // Fault detected (review of #4089): `partial` reached only groups with hits
  // and no panel read it, so an incomplete search with no hits read "No matches".
  it("shows incomplete coverage, with or without hits", async () => {
    const partial = (hits: ReturnType<typeof hit>[]) => ({ ...result(hits), partial: true });
    const none = await fanoutSearch([computer("main", "Main computer", async () => partial([]))], "x", new AbortController().signal, 500);
    expect(none.incomplete).toEqual(["main"]);
    expect(none.header).toBe("No matches · Incomplete results");
    const some = await fanoutSearch([computer("main", "Main computer", async () => partial([hit("a", 1, "x")]))], "x", new AbortController().signal, 500);
    expect(some.header).toBe("1 match · 1 computer · Incomplete results");
  });

  // Fault detected (review of #4089): only the first page of 50 hits was ever read.
  it("follows nextCursor for later matches, and marks what it could not read", async () => {
    const pages: Array<string | undefined> = [];
    const paged = computer("main", "Main computer", async (_q, _signal, filters) => {
      pages.push(filters?.cursor);
      const offset = Number(filters?.cursor ?? "0");
      const total = filters?.agentsOnly ? 400 : 120;
      const hits = Array.from({ length: Math.min(50, total - offset) }, (_, i) => hit(`t${offset + i}`, offset + i + 1, "x"));
      const next = offset + hits.length;
      return { ...result(hits), nextCursor: next < total ? String(next) : null };
    });
    const all = await fanoutSearch([paged], "x", new AbortController().signal, 1_000);
    expect(pages).toEqual([undefined, "50", "100"]);
    expect(all.matches).toBe(120);
    expect(all.incomplete).toEqual([]);
    const capped = await fanoutSearch([paged], "x", new AbortController().signal, 1_000, { filters: { agentsOnly: true } });
    expect(capped.matches).toBe(200);
    expect(capped.incomplete).toEqual(["main"]);
  });

  it("keeps the pages already read when a later page fails", async () => {
    const flaky = computer("main", "Main computer", async (_q, _signal, filters) => {
      if (filters?.cursor) throw new Error("rate_limited");
      return { ...result([hit("a", 1, "x")]), nextCursor: "1" };
    });
    const out = await fanoutSearch([flaky], "x", new AbortController().signal, 1_000);
    expect(out.matches).toBe(1);
    expect(out.unreachable).toEqual([]);
    expect(out.incomplete).toEqual(["main"]);
  });

  it("newer query aborts the older", async () => {
    const signals: AbortSignal[] = [];
    const computers = [computer("main", "Main computer", (_q, signal) => { signals.push(signal); return new Promise(() => undefined); })];
    const first = new AbortController();
    void fanoutSearch(computers, "a", first.signal, 5_000);
    first.abort();
    expect(signals[0]!.aborted).toBe(true);
  });
});

describe("QuickTerminalSearch", () => {
  it.each([
    ["Linux x86_64", "Ctrl+Enter"],
    ["Win32", "Ctrl+Enter"],
    ["MacIntel", "⌘↵"],
  ])("labels the split shortcut for %s", (platform, shortcut) => {
    const platformMock = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    try {
      render(<QuickTerminalSearch computers={[]} onOpen={() => undefined} onClose={() => undefined} />);
      expect(screen.getByText(new RegExp(shortcut.replace("+", "\\+") + " open in split"))).toBeTruthy();
    } finally {
      platformMock.mockRestore();
    }
  });

  it("groups results by computer, and Enter attaches while ⌘Enter opens a split", async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const computers = [
      computer("main", "Main computer", async () => result([hit("fix tests", 3, "FAIL src/a.test.ts")])),
      computer("mac", "This Mac", async () => result([hit("dev server", 1, "FAIL nothing")])),
    ];
    render(<QuickTerminalSearch computers={computers} onOpen={onOpen} onClose={() => undefined} now={Date.parse("2026-12-08T02:00:00.000Z")} />);
    fireEvent.change(screen.getByLabelText("Find terminal", { selector: "input" }), { target: { value: "FAIL" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(screen.getByText("2 matches · 2 computers")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Find terminal" }).classList.contains("ph-no-capture")).toBe(true);
    expect(screen.getByRole("group", { name: "Main computer" })).toBeTruthy();
    expect(screen.getByText("main:main/3")).toBeTruthy();
    const input = screen.getByLabelText("Find terminal", { selector: "input" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ address: "main:main/3", split: false }));
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ address: "mac:main/1", split: true }));
  });

  it("keeps the first result reachable when ArrowDown arrives before the search completes", async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const computers = [computer("main", "Main computer", async () => result([hit("deploy-check", 3, "deploy")]))];
    render(<QuickTerminalSearch computers={computers} onOpen={onOpen} onClose={() => undefined} />);
    const input = screen.getByLabelText("Find terminal", { selector: "input" });
    fireEvent.change(input, { target: { value: "deploy" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ address: "main:main/3", split: false }));
    expect(input.getAttribute("aria-activedescendant")).toBe(screen.getByRole("option").id);
  });

  it("never attaches a result from the previous query or the previously selected computer", async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const main = [computer("main", "Main computer", async query => result([hit(query, 1, query)]))];
    const mac = [computer("mac", "This Mac", async query => result([hit(query, 2, query)]))];
    const picker = (computers: SearchComputer[]) => <QuickTerminalSearch computers={computers} onOpen={onOpen} onClose={() => undefined} />;
    const view = render(picker(main));
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "build" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(screen.getByRole("option", { name: /build/ })).toBeTruthy();

    fireEvent.change(input, { target: { value: "deploy" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpen).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    view.rerender(picker(mac));
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    expect(onOpen).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ computer: "mac", address: "mac:main/2", split: true }));
  });

  it("filters by the computer's live state and only opens a visible result", async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const main = computer("main", "Main computer", async () => result([hit("deploy", 3, "deploy")]));
    const mac = computer("mac", "This computer", async () => result([hit("deploy", 3, "deploy")]));
    const liveStatusOf = (slug: string) => slug === "main" ? { status: "working" as const, stale: false } : null;
    render(<QuickTerminalSearch computers={[main, mac]} liveStatusOf={liveStatusOf} initialQuery="deploy" onOpen={onOpen} onClose={() => undefined} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    const input = screen.getByRole("combobox");
    expect(screen.getAllByRole("option")).toHaveLength(2);

    fireEvent.keyDown(input, { key: "b", code: "KeyB" });
    expect(screen.getAllByRole("option")).toHaveLength(2);
    fireEvent.keyDown(screen.getByRole("button", { name: "All" }), { key: "b", code: "KeyB" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Needs you", pressed: true }));
    expect(screen.getByRole("option", { name: /mac:main\/3.*Needs you/i })).toBeTruthy();
    expect(screen.getByText("1 match · 2 computers")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ computer: "mac", split: false }));

    fireEvent.click(screen.getByRole("button", { name: "Working" }));
    expect(screen.getByRole("option", { name: /main:main\/3.*Working/i })).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ computer: "main", split: true }));

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByRole("status").textContent).toContain("No matches");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("keeps the selected ref when live facts change and requires a new selection if it disappears", async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const computers = [computer("main", "Main computer", async () => result([
      hit("deploy 1", 1, "deploy"), hit("deploy 2", 2, "deploy"), hit("deploy 3", 3, "deploy"),
    ]))];
    const picker = (moved: readonly number[]) => <QuickTerminalSearch computers={computers} initialQuery="deploy" onOpen={onOpen} onClose={() => undefined}
      liveStatusOf={(_computer, ref) => moved.includes(Number(ref.tabId.slice(3))) ? { status: "working", stale: false } : null} />;
    const view = render(picker([]));
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    const input = screen.getByRole("combobox");
    fireEvent.click(screen.getByRole("button", { name: "Needs you" }));
    fireEvent.keyDown(input, { key: "ArrowDown" });

    view.rerender(picker([1]));
    expect(screen.getByRole("option", { selected: true }).getAttribute("aria-label")).toContain("deploy 2");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ address: "main:main/2" }));

    view.rerender(picker([1, 2]));
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ address: "main:main/3" }));
  });

  it("no skeleton before 150ms, and an unreachable world offers Retry instead of 'No matches'", async () => {
    vi.useFakeTimers();
    const onRetry = vi.fn();
    const computers = [computer("main", "Main computer", () => new Promise((_, reject) => setTimeout(() => reject(new Error("down")), 400)))];
    const { container } = render(<QuickTerminalSearch computers={computers} onOpen={() => undefined} onClose={() => undefined} onRetry={onRetry} />);
    fireEvent.change(screen.getByLabelText("Find terminal", { selector: "input" }), { target: { value: "x" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(120 + 100); });
    expect(container.querySelector("[aria-busy='true']")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(container.querySelector("[aria-busy='true']")).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(container.textContent).toContain("No computers reachable");
    expect(container.textContent).not.toContain("No matches");
    fireEvent.click(screen.getByText("Retry"));
    expect(onRetry).toHaveBeenCalled();
  });
});

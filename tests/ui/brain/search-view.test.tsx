// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrainSearchResponse } from "../../../packages/contracts/src/brain/index";
import { SearchView } from "../../../packages/ui/src/brain/SearchView";

const at = "2026-12-08T00:00:00.000Z";

function response(query: string, titles: string[], searched = 40): BrainSearchResponse {
  return {
    query,
    groups: titles.length === 0 ? [] : [{
      type: "note", total: titles.length,
      results: titles.map((title, index) => ({
        id: `${query}-${index}`, type: "note" as const, title, path: `Areas/${title}.md`,
        snippet: { text: `Renew the ${query} before May`, highlights: [[10, 10 + query.length] as [number, number]] },
        occurredAt: at, source: { kind: "vault", label: "~/brain", computerName: "Main computer" },
      })),
    }],
    searched: { note: searched },
    unavailable: [{ type: "chat", reason: "not_built" }, { type: "file", reason: "not_built" }],
    durationMs: 12.4,
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("Brain SearchView", () => {
  it("debounces typing at 120 ms and sends one request for the last query", async () => {
    const search = vi.fn(async (q: string) => response(q, ["Documents"]));
    render(<SearchView client={{ search }} onOpenNote={vi.fn()} nowMs={Date.parse(at)} />);
    const input = screen.getByRole("textbox", { name: "Search your brain" });
    fireEvent.change(input, { target: { value: "p" } });
    act(() => { vi.advanceTimersByTime(60); });
    fireEvent.change(input, { target: { value: "passport" } });
    act(() => { vi.advanceTimersByTime(119); });
    expect(search).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith("passport", 20);
  });

  it("shows true counts, highlights as <mark> text, and the unavailable line instead of fake rows", async () => {
    const search = vi.fn(async (q: string) => response(q, ["Documents", "Daily"], 312));
    render(<SearchView client={{ search }} onOpenNote={vi.fn()} nowMs={Date.parse(at)} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Search your brain" }), { target: { value: "passport" } });
    await act(async () => { vi.advanceTimersByTime(120); });
    expect(screen.getByRole("status")).toHaveTextContent("2 results · 12 ms");
    expect(screen.getByText("Searched 312 notes")).toBeInTheDocument();
    const marks = document.querySelectorAll("mark");
    expect(marks.length).toBeGreaterThan(0);
    expect(marks[0]!.textContent).toBe("passport");
    expect(marks[0]!.innerHTML).toBe("passport");
    expect(screen.getByText("Chats and files aren't searched yet")).toBeInTheDocument();
    expect(screen.queryByText(/^Chat ·/)).not.toBeInTheDocument();
    // Without an Ask handler the button is not offered at all.
    expect(screen.queryByRole("button", { name: "Ask instead" })).not.toBeInTheDocument();
  });

  it("turns the query into a question with Ask instead", async () => {
    const search = vi.fn(async (q: string) => response(q, ["Documents"]));
    const onAsk = vi.fn();
    render(<SearchView client={{ search }} onOpenNote={vi.fn()} nowMs={Date.parse(at)} onAsk={onAsk} />);
    const ask = screen.getByRole("button", { name: "Ask instead" });
    expect(ask).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Search your brain" }), { target: { value: "when does my passport expire" } });
    fireEvent.click(ask);
    expect(onAsk).toHaveBeenCalledWith("when does my passport expire");
  });

  it("keeps the previous results visible until the newer ones arrive", async () => {
    const second = deferred<BrainSearchResponse>();
    const search = vi.fn(async (q: string) => (q === "pass" ? response(q, ["First result"]) : second.promise));
    render(<SearchView client={{ search }} onOpenNote={vi.fn()} nowMs={Date.parse(at)} />);
    const input = screen.getByRole("textbox", { name: "Search your brain" });
    fireEvent.change(input, { target: { value: "pass" } });
    await act(async () => { vi.advanceTimersByTime(120); });
    expect(screen.getAllByText(/First result/).length).toBeGreaterThan(0);
    fireEvent.change(input, { target: { value: "passport" } });
    await act(async () => { vi.advanceTimersByTime(120); });
    expect(screen.getAllByText(/First result/).length).toBeGreaterThan(0);
    await act(async () => { second.resolve(response("passport", ["Second result"])); });
    expect(screen.queryByText(/First result/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/Second result/).length).toBeGreaterThan(0);
  });

  it("says nothing matches for an empty result, and opens the selected note on Enter", async () => {
    const onOpenNote = vi.fn();
    const search = vi.fn(async (q: string) => response(q, q === "zebra" ? [] : ["Documents"]));
    render(<SearchView client={{ search }} onOpenNote={onOpenNote} nowMs={Date.parse(at)} />);
    const input = screen.getByRole("textbox", { name: "Search your brain" });
    fireEvent.change(input, { target: { value: "zebra" } });
    await act(async () => { vi.advanceTimersByTime(120); });
    expect(screen.getByText("Nothing in your brain matches “zebra”.")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "passport" } });
    await act(async () => { vi.advanceTimersByTime(120); });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpenNote).toHaveBeenCalledWith("Areas/Documents.md");
  });
});

describe("SearchView app results", () => {
  afterEach(cleanup);
  it("opens the app that holds an app result", async () => {
    const response: BrainSearchResponse = {
      query: "passport", durationMs: 3, searched: { note: 0, app: 2 }, unavailable: [],
      groups: [{ type: "app", total: 1, results: [{ id: "notes:1", type: "app", title: "Passport", path: null, appSlug: "notes",
        snippet: { text: "Renew the passport", highlights: [[10, 18]] }, occurredAt: "2026-12-08T01:00:00.000Z", source: { kind: "app", label: "Notes", computerName: "Mac" } }] }],
    };
    const onOpenApp = vi.fn();
    render(<SearchView client={{ search: vi.fn().mockResolvedValue(response) }} nowMs={Date.parse("2026-12-08T02:00:00.000Z")} debounceMs={0} onOpenNote={vi.fn()} onOpenApp={onOpenApp} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Search your brain" }), { target: { value: "passport" } });
    await act(async () => { vi.advanceTimersByTime(10); });
    expect(screen.getByRole("status")).toHaveTextContent("1 result · 3 ms");
    expect(screen.getByText("Searched 2 items")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open in Notes" }));
    expect(onOpenApp).toHaveBeenCalledWith("notes", "Notes");
  });
});

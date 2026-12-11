// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrainAskResult, BrainAskSource } from "../../../packages/contracts/src/brain/index";
import { AskView } from "../../../packages/ui/src/brain/AskView";

afterEach(() => { cleanup(); });

const sources: BrainAskSource[] = [
  { n: 1, itemId: "a", type: "note", title: "Trip to Lisbon", path: "Projects/Trip to Lisbon.md", excerpt: "Flights booked with TAP.", occurredAt: "2026-12-08T08:00:00.000Z" },
  { n: 2, itemId: "b", type: "note", title: "Maya Chen", path: "People/Maya Chen.md", excerpt: "Maya joins on the 17th.", occurredAt: "2026-12-01T08:00:00.000Z" },
];

function result(patch: Partial<BrainAskResult>): BrainAskResult {
  return {
    status: "answered", answer: "Flights are booked with TAP [1]. Maya joins on the 17th [2].", cited: [1, 2], sources,
    scope: { searched: { note: 312 }, droppedGoogle: 0 }, route: { label: "Matrix AI" }, durationMs: 2100, ...patch,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function setup(answer: Promise<BrainAskResult>, preview = Promise.resolve({ sources, searched: { note: 312 } })) {
  const client = {
    askSources: vi.fn(() => preview),
    ask: vi.fn(() => answer),
  };
  const onOpenNote = vi.fn();
  const onSearch = vi.fn();
  render(<AskView client={client} initialQuestion="What did Maya and I decide about Lisbon?" nowMs={Date.parse("2026-12-08T10:00:00.000Z")} onOpenNote={onOpenNote} onSearch={onSearch} />);
  return { client, onOpenNote, onSearch };
}

describe("Brain AskView", () => {
  it("shows the sources before the answer arrives, then a cited answer whose citations open their notes", async () => {
    const answer = deferred<BrainAskResult>();
    const h = setup(answer.promise);
    expect(await screen.findByRole("button", { name: "Source 1: Trip to Lisbon" })).toBeInTheDocument();
    expect(screen.getByText("searched 312 notes")).toBeInTheDocument();
    expect(screen.queryByText(/Flights are booked/)).not.toBeInTheDocument();
    answer.resolve(result({}));
    fireEvent.click(await screen.findByRole("button", { name: "Open source 2: Maya Chen" }));
    expect(h.onOpenNote).toHaveBeenCalledWith("People/Maya Chen.md");
    expect(screen.getByText(/Answered with Matrix AI/)).toBeInTheDocument();
    expect(h.client.ask).toHaveBeenCalledWith({ question: "What did Maya and I decide about Lisbon?", scope: { kind: "all" } });
  });

  it("keeps adjacent citations and their period in one line-break group", async () => {
    const answer = "Maya joins on the 17th [1][2]. The original note has [999].";
    const h = setup(Promise.resolve(result({ answer })));
    const lastCitation = await screen.findByRole("button", { name: "Open source 2: Maya Chen" });
    const textGroup = lastCitation.parentElement;
    expect(textGroup).toHaveTextContent(/^\[1\]\[2\]\.$/);
    expect(lastCitation.closest("p")?.textContent).toBe(answer);
    fireEvent.click(lastCitation);
    expect(h.onOpenNote).toHaveBeenCalledWith("People/Maya Chen.md");
    expect(screen.queryByRole("button", { name: /Open source 999/ })).not.toBeInTheDocument();
  });

  it("says nothing matches and offers Search when there are no sources", async () => {
    const h = setup(Promise.resolve(result({ status: "no_sources", answer: null, cited: [], sources: [], route: null })));
    fireEvent.click(await screen.findByRole("button", { name: "Search instead" }));
    expect(h.onSearch).toHaveBeenCalledWith("What did Maya and I decide about Lisbon?");
  });

  it("keeps final citation numbers and drops preview-only cards when retrieval finishes last", async () => {
    const preview = deferred<{ sources: BrainAskSource[]; searched: { note: number } }>();
    const finalSource = { ...sources[1]!, n: 1 };
    const h = setup(Promise.resolve(result({
      answer: "Maya joins on the 17th [1].", cited: [1], sources: [finalSource],
      scope: { searched: { note: 311 }, droppedGoogle: 0 },
    })), preview.promise);
    await screen.findByRole("button", { name: "Source 1: Maya Chen" });

    await act(async () => preview.resolve({ sources, searched: { note: 312 } }));

    expect(screen.queryByRole("button", { name: "Source 1: Trip to Lisbon" })).not.toBeInTheDocument();
    expect(screen.getByText("searched 311 notes · 2.1 s")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Source 1: Maya Chen" }));
    expect(h.onOpenNote).toHaveBeenLastCalledWith("People/Maya Chen.md");
  });

  it("keeps a failed turn settled when the preview finishes late", async () => {
    const preview = deferred<{ sources: BrainAskSource[]; searched: { note: number } }>();
    setup(Promise.reject(new Error("request failed")), preview.promise);
    await screen.findByRole("alert");

    await act(async () => preview.resolve({ sources, searched: { note: 312 } }));

    expect(screen.getByRole("article", { busy: false })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  });

  it("never renders an ungrounded answer, but keeps the matches", async () => {
    setup(Promise.resolve(result({ status: "ungrounded", answer: null, cited: [] })));
    expect(await screen.findByText(/Couldn't ground an answer/)).toBeInTheDocument();
    expect(screen.queryByText(/Flights are booked/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open source/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Source 1: Trip to Lisbon" })).toBeInTheDocument();
  });

  it("explains a missing AI route with the sources still shown", async () => {
    setup(Promise.resolve(result({ status: "no_route", answer: null, cited: [], route: null })));
    expect(await screen.findByText(/Answering needs an AI route/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Source 2: Maya Chen" })).toBeInTheDocument();
  });

  it("keeps the sources on a timeout and retries on demand", async () => {
    const h = setup(Promise.resolve(result({ status: "timed_out", answer: null, cited: [] })));
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(h.client.ask).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Source 1: Trip to Lisbon" })).toBeInTheDocument();
  });

  it("names Google sources the route may not receive", async () => {
    setup(Promise.resolve(result({ scope: { searched: { note: 312 }, droppedGoogle: 2 } })));
    expect(await screen.findByText("Mail sources aren't sent to this model (2).")).toBeInTheDocument();
  });

  it("reports separate source counts and only counts the sources the gateway reported", async () => {
    setup(Promise.resolve(result({ scope: { searched: { note: 312, app: 4 }, droppedGoogle: 0 } })));
    const coverage = screen.getByRole("complementary", { name: "Searching" });
    expect(await within(coverage).findByText("Apps")).toBeInTheDocument();
    expect(within(coverage).getByText("312")).toBeInTheDocument();
    expect(within(coverage).getByText("4")).toBeInTheDocument();
    expect(screen.getByText("searched 316 items · 2.1 s")).toBeInTheDocument();
  });

  it("copies only the settled answer as plain text with its citation numbers", async () => {
    const clipboard = { writeText: vi.fn(async (_text: string) => {}) };
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: clipboard } }));
    try {
      const answer = deferred<BrainAskResult>();
      setup(answer.promise);
      await screen.findByRole("button", { name: "Source 1: Trip to Lisbon" });
      expect(screen.queryByRole("button", { name: "Copy answer" })).not.toBeInTheDocument();
      const final = result({});
      answer.resolve(final);
      fireEvent.click(await screen.findByRole("button", { name: "Copy answer" }));
      expect(clipboard.writeText).toHaveBeenCalledWith(final.answer);
      expect(await screen.findByText("Copied")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

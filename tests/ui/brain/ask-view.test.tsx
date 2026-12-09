// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { brainAskStatusCopy, type BrainAskResult, type BrainAskSource } from "@matrix-os/contracts/brain";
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

function setup(answer: Promise<BrainAskResult>) {
  const client = {
    askSources: vi.fn(async () => ({ sources, searched: { note: 312 } })),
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

  it("says nothing matches and offers Search when there are no sources", async () => {
    const h = setup(Promise.resolve(result({ status: "no_sources", answer: null, cited: [], sources: [], route: null })));
    fireEvent.click(await screen.findByRole("button", { name: "Search instead" }));
    expect(h.onSearch).toHaveBeenCalledWith("What did Maya and I decide about Lisbon?");
  });

  it("keeps the answer's numbered sources when preliminary retrieval finishes later", async () => {
    const preliminary = deferred<{ sources: BrainAskSource[]; searched: Record<string, number> }>();
    const finalSource = { ...sources[1]!, n: 1 };
    const client = {
      askSources: () => preliminary.promise,
      ask: async () => result({ answer: "Maya joins on the 17th [1].", sources: [finalSource], cited: [1],
        scope: { searched: { note: 12 }, droppedGoogle: 0 } }),
    };
    const open = vi.fn();
    render(<AskView client={client} initialQuestion="Who joins the trip?" nowMs={0} onOpenNote={open} onSearch={vi.fn()} />);
    await screen.findByRole("button", { name: "Open source 1: Maya Chen" });
    await act(async () => { preliminary.resolve({ sources, searched: { note: 312 } }); });
    expect(screen.queryByRole("button", { name: "Source 1: Trip to Lisbon" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Source 1: Maya Chen" }));
    expect(open).toHaveBeenCalledWith(finalSource.path);
    expect(screen.getByText("searched 12 notes", { exact: false })).toBeVisible();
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

  it("uses the shared failure message and keeps Retry actionable", async () => {
    const h = setup(Promise.resolve(result({ status: "failed", answer: null, cited: [] })));
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(retry.closest("p")).toHaveTextContent(brainAskStatusCopy("failed"));
    fireEvent.click(retry);
    expect(h.client.ask).toHaveBeenCalledTimes(2);
  });

  it("names Google sources the route may not receive", async () => {
    setup(Promise.resolve(result({ scope: { searched: { note: 312 }, droppedGoogle: 2 } })));
    expect(await screen.findByText("Mail sources aren't sent to this model (2).")).toBeInTheDocument();
  });
});

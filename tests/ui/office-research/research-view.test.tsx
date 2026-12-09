// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResearchView } from "../../../packages/ui/src/office-research/ResearchView";
import {
  createFixtureResearchClient,
  RESEARCH_FIXTURE_ANSWER,
  RESEARCH_FIXTURE_QUESTION,
  type ResearchAnswer,
  type ResearchClient,
} from "../../../packages/ui/src/office-research/research-model";

void React;
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function scriptedClient(...replies: Array<() => Promise<ResearchAnswer>>): ResearchClient & { ask: ReturnType<typeof vi.fn> } {
  let call = 0;
  const ask = vi.fn((_input: { query: string; scope?: string }, _signal?: AbortSignal) => {
    const reply = replies[Math.min(call, replies.length - 1)]!;
    call += 1;
    return reply();
  });
  return { available: () => true, ask };
}

async function askFixture(client: ResearchClient = createFixtureResearchClient({ available: true, delayMs: 0 })) {
  render(<ResearchView client={client} />);
  const input = screen.getByRole("textbox", { name: "Ask a research question" });
  fireEvent.change(input, { target: { value: RESEARCH_FIXTURE_QUESTION } });
  fireEvent.keyDown(input, { key: "Enter" });
  await screen.findByText(RESEARCH_FIXTURE_ANSWER.answer);
}

describe("ResearchView (38.7 Research)", () => {
  it("starts on the first-run state with the question input", () => {
    render(<ResearchView client={createFixtureResearchClient({ available: true })} />);
    expect(screen.getByText("Research")).toBeInTheDocument();
    expect(screen.getByText("Files, mail and connected knowledge")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Ask across your work" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Ask a research question" })).toBeInTheDocument();
  });

  it("renders the Figma answer: question, answer, model line, 3 citation chips and 4 sources with origins", async () => {
    await askFixture();
    expect(screen.getByText(RESEARCH_FIXTURE_QUESTION)).toBeInTheDocument();
    expect(screen.getByText("Opus 5 · 14s")).toBeInTheDocument();
    const chips = within(screen.getByRole("list", { name: "Citations" })).getAllByRole("button");
    expect(chips.map((chip) => chip.textContent)).toEqual(["MSA v4 §7", "Email · Sep 14", "OPS-188"]);
    const searched = screen.getByRole("region", { name: "Searched" });
    const rows = within(searched).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "Acme-MSA-v4.docxOrg drive", "12 emails with RosaMail", "OPS-188, OPS-190Jira", "Uptime policyNotion",
    ]);
    expect(within(searched).getByText("Agentic retrieval: plans queries, reads, and cites every claim.")).toBeInTheDocument();
  });

  it("reports the topic title for the tab once answered", async () => {
    const onTitleChange = vi.fn();
    render(<ResearchView client={createFixtureResearchClient({ available: true, delayMs: 0 })} initialQuery={RESEARCH_FIXTURE_QUESTION} onTitleChange={onTitleChange} />);
    await screen.findByText(RESEARCH_FIXTURE_ANSWER.answer);
    expect(onTitleChange).toHaveBeenLastCalledWith("Research · Acme uptime");
  });

  it("highlights the cited source row when its chip is clicked", async () => {
    await askFixture();
    const rows = within(screen.getByRole("region", { name: "Searched" })).getAllByRole("listitem");
    expect(rows.some((row) => row.getAttribute("aria-current") === "true")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Email · Sep 14" }));
    expect(rows[1]).toHaveAttribute("aria-current", "true");
    expect(rows[0]).not.toHaveAttribute("aria-current");
    fireEvent.click(screen.getByRole("button", { name: "OPS-188" }));
    expect(rows[2]).toHaveAttribute("aria-current", "true");
    expect(rows[1]).not.toHaveAttribute("aria-current");
  });

  it("copies the answer", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await askFixture();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy answer" })); });
    expect(writeText).toHaveBeenCalledWith(RESEARCH_FIXTURE_ANSWER.answer);
  });

  it("shows a skeleton while researching", async () => {
    const client = scriptedClient(() => new Promise<ResearchAnswer>(() => undefined));
    render(<ResearchView client={client} initialQuery="Where is the Q3 plan?" />);
    expect(await screen.findByLabelText("Researching")).toBeInTheDocument();
    expect(screen.getByText("Where is the Q3 plan?")).toBeInTheDocument();
  });

  it("on failure shows the alert, and Retry asks again", async () => {
    const client = scriptedClient(() => Promise.reject(new Error("bridge down")), () => Promise.resolve(RESEARCH_FIXTURE_ANSWER));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<ResearchView client={client} initialQuery={RESEARCH_FIXTURE_QUESTION} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't research that. Try again.");
    expect(alert).not.toHaveTextContent("bridge down");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await screen.findByText(RESEARCH_FIXTURE_ANSWER.answer);
    expect(client.ask).toHaveBeenCalledTimes(2);
    expect(client.ask.mock.calls[1]![0]).toEqual({ query: RESEARCH_FIXTURE_QUESTION });
  });

  it("an answer the bridge mangles counts as a failure, never renders", async () => {
    const client = scriptedClient(() => Promise.resolve({ ...RESEARCH_FIXTURE_ANSWER, sources: "nope" } as unknown as ResearchAnswer));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<ResearchView client={client} initialQuery="q" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't research that. Try again.");
  });

  it("Cancel stops the request and puts the question back", async () => {
    const client = scriptedClient(() => new Promise<ResearchAnswer>(() => undefined));
    render(<ResearchView client={client} initialQuery="Where is the Q3 plan?" />);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    const signal = client.ask.mock.calls[0]![1] as AbortSignal;
    expect(signal.aborted).toBe(true);
    expect(screen.queryByLabelText("Researching")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Ask a research question" })).toHaveValue("Where is the Q3 plan?");
  });

  it("past the deadline shows No answer with Retry, and aborts the request", async () => {
    const client = scriptedClient(() => new Promise<ResearchAnswer>(() => undefined), () => Promise.resolve(RESEARCH_FIXTURE_ANSWER));
    render(<ResearchView client={client} initialQuery={RESEARCH_FIXTURE_QUESTION} deadlineMs={30} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("No answer");
    expect((client.ask.mock.calls[0]![1] as AbortSignal).aborted).toBe(true);
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByText(RESEARCH_FIXTURE_ANSWER.answer)).toBeInTheDocument());
  });

  it("ignores a late answer after the deadline", async () => {
    let settle!: (answer: ResearchAnswer) => void;
    const client = scriptedClient(() => new Promise<ResearchAnswer>((resolve) => { settle = resolve; }));
    render(<ResearchView client={client} initialQuery="q" deadlineMs={20} />);
    await screen.findByRole("alert");
    await act(async () => { settle(RESEARCH_FIXTURE_ANSWER); });
    expect(screen.queryByText(RESEARCH_FIXTURE_ANSWER.answer)).not.toBeInTheDocument();
  });
});

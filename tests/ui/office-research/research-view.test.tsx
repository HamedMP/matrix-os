// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResearchView } from "../../../packages/ui/src/office-research/ResearchView";
import {
  createFixtureResearchClient,
  RESEARCH_FIXTURE_QUESTION,
  RESEARCH_FIXTURE_RESULT,
  type ResearchClient,
  type ResearchResult,
} from "../../../packages/ui/src/office-research/research-model";

void React;
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const FIGMA_PROSE = "Across 3 sources: the MSA v4 (§7) promises 99.9% monthly uptime with service credits; a Sep email from Rosa asked for 99.95%, which we declined; ticket OPS-188 tracks two outages in Nov (total 41 min, within SLA).";

/** A live-shaped BrainAskResult (WS-7 example) with no seeded presentation. */
function live(patch: Partial<ResearchResult> = {}): ResearchResult {
  return {
    status: "answered", answer: "The review is on Friday [1]. Maya joins [2].", cited: [1, 2],
    sources: [
      { n: 1, type: "note", itemId: "fixture-review", title: "Project review", path: "Projects/Review.md", excerpt: "Review on Friday.", occurredAt: "2026-12-08T10:00:00.000Z" },
      { n: 2, type: "email", itemId: "mail-1", title: "Re: onboarding", path: null, excerpt: "Maya joins on the 17th.", occurredAt: "2026-09-14T10:00:00.000Z" },
      { n: 3, type: "app", itemId: "app-1", title: "Q4 renewals", path: null, appSlug: "subscriptions", appLabel: "Subscriptions", excerpt: "", occurredAt: "2026-12-01T10:00:00.000Z" },
    ],
    scope: { searched: { note: 312 }, droppedGoogle: 0 }, route: { label: "Matrix AI" }, durationMs: 2_100, ...patch,
  };
}

function scriptedClient(...replies: Array<() => Promise<unknown>>): ResearchClient & { ask: ReturnType<typeof vi.fn> } {
  let call = 0;
  const ask = vi.fn((_request: { question: string }, _signal?: AbortSignal) => {
    const reply = replies[Math.min(call, replies.length - 1)]!;
    call += 1;
    return reply();
  });
  return { available: () => true, ask };
}

const searched = () => screen.getByRole("region", { name: "Searched" });
const rows = () => within(searched()).queryAllByRole("listitem");

async function askFixture() {
  render(<ResearchView client={createFixtureResearchClient({ available: true, delayMs: 0 })} />);
  const input = screen.getByRole("textbox", { name: "Ask a research question" });
  fireEvent.change(input, { target: { value: RESEARCH_FIXTURE_QUESTION } });
  fireEvent.keyDown(input, { key: "Enter" });
  await screen.findByText(FIGMA_PROSE);
}

describe("ResearchView (38.7 Research, WS-7 BrainAskResult)", () => {
  it("starts on the first-run state with the question input", () => {
    render(<ResearchView client={createFixtureResearchClient({ available: true })} />);
    expect(screen.getByText("Research")).toBeInTheDocument();
    expect(screen.getByText("Files, mail and connected knowledge")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Ask across your work" })).toBeInTheDocument();
  });

  it("renders the Figma answer from the seeded fixture: prose, route line, 3 chips and 4 connector rows", async () => {
    await askFixture();
    expect(screen.getByText(RESEARCH_FIXTURE_QUESTION)).toBeInTheDocument();
    expect(screen.getByText("Opus 5 · 14s")).toBeInTheDocument();
    const chips = within(screen.getByRole("list", { name: "Citations" })).getAllByRole("button");
    expect(chips.map((chip) => chip.textContent)).toEqual(["MSA v4 §7", "Email · Sep 14", "OPS-188"]);
    expect(rows().map((row) => row.textContent)).toEqual([
      "Acme-MSA-v4.docxOrg drive", "12 emails with RosaMail", "OPS-188, OPS-190Jira", "Uptime policyNotion",
    ]);
    expect(within(searched()).getByText("Agentic retrieval: plans queries, reads, and cites every claim.")).toBeInTheDocument();
  });

  it("asks WS-7 with { question } and sends the question it was given", async () => {
    const client = scriptedClient(() => Promise.resolve(live()));
    render(<ResearchView client={client} initialQuery="When is the review?" />);
    await screen.findByText("The review is on Friday. Maya joins.");
    expect(client.ask.mock.calls[0]![0]).toEqual({ question: "When is the review?" });
  });

  it("renders a live result: chips from the [n] markers, real source rows, searched count", async () => {
    render(<ResearchView client={scriptedClient(() => Promise.resolve(live()))} initialQuery="When is the review?" />);
    await screen.findByText("The review is on Friday. Maya joins.");
    expect(screen.getByText("Matrix AI · 2s")).toBeInTheDocument();
    const chips = within(screen.getByRole("list", { name: "Citations" })).getAllByRole("button");
    expect(chips.map((chip) => chip.textContent)).toEqual(["Project review", "Email · Sep 14"]);
    expect(rows().map((row) => row.textContent)).toEqual(["Project reviewNote", "Re: onboardingMail", "Q4 renewalsSubscriptions"]);
    expect(within(searched()).getByText("312 notes searched")).toBeInTheDocument();
    expect(within(searched()).queryByText(/Google/)).not.toBeInTheDocument();
  });

  it("says how many Google snippets were held back", async () => {
    render(<ResearchView client={scriptedClient(() => Promise.resolve(live({ scope: { searched: { note: 3 }, droppedGoogle: 2 } })))} initialQuery="q" />);
    expect(await within(searched()).findByText("2 Google snippets were not sent to Matrix AI.")).toBeInTheDocument();
  });

  it("hides the route line when no model was called", async () => {
    render(<ResearchView client={scriptedClient(() => Promise.resolve(live({ route: null })))} initialQuery="q" />);
    await screen.findByText("The review is on Friday. Maya joins.");
    expect(screen.queryByText(/ · \d/)).not.toBeInTheDocument();
  });

  it("highlights the cited source row when its chip is clicked", async () => {
    await askFixture();
    expect(rows().some((row) => row.getAttribute("aria-current") === "true")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Email · Sep 14" }));
    expect(rows()[1]).toHaveAttribute("aria-current", "true");
    fireEvent.click(screen.getByRole("button", { name: "OPS-188" }));
    expect(rows()[2]).toHaveAttribute("aria-current", "true");
    expect(rows()[1]).not.toHaveAttribute("aria-current");
  });

  it("copies the answer prose", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await askFixture();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy answer" })); });
    expect(writeText).toHaveBeenCalledWith(FIGMA_PROSE);
  });

  it("names the tab after the topic once answered", async () => {
    const onTitleChange = vi.fn();
    render(<ResearchView client={createFixtureResearchClient({ available: true, delayMs: 0 })} initialQuery={RESEARCH_FIXTURE_QUESTION} onTitleChange={onTitleChange} />);
    await screen.findByText(FIGMA_PROSE);
    expect(onTitleChange).toHaveBeenLastCalledWith("Research · Acme uptime");
  });

  describe("every WS-7 status", () => {
    it("no_sources: nothing matched, no answer, no chips", async () => {
      render(<ResearchView client={scriptedClient(() => Promise.resolve(live({ status: "no_sources", answer: null, cited: [], sources: [], route: null })))} initialQuery="q" />);
      expect(await screen.findByText("Nothing you can search matched that question.")).toBeInTheDocument();
      expect(screen.queryByRole("list", { name: "Citations" })).not.toBeInTheDocument();
      expect(within(searched()).getByText("No sources matched.")).toBeInTheDocument();
    });

    it("ungrounded: says so and keeps the closest sources", async () => {
      render(<ResearchView client={scriptedClient(() => Promise.resolve(live({ status: "ungrounded", answer: null, cited: [] })))} initialQuery="q" />);
      expect(await screen.findByText("Couldn't ground an answer in your sources. The closest matches are under Searched.")).toBeInTheDocument();
      expect(rows()).toHaveLength(3);
    });

    it("no_route: points to Agents & providers", async () => {
      const onOpenSettings = vi.fn();
      render(<ResearchView client={scriptedClient(() => Promise.resolve(live({ status: "no_route", answer: null, cited: [], route: null })))} initialQuery="q" onOpenSettings={onOpenSettings} />);
      expect(await screen.findByText(/Answering needs an AI route/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Open Agents & providers" }));
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
    });

    it("timed_out: No answer with Retry", async () => {
      const client = scriptedClient(() => Promise.resolve(live({ status: "timed_out", answer: null, cited: [] })), () => Promise.resolve(live()));
      render(<ResearchView client={client} initialQuery="q" />);
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("No answer");
      fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
      await screen.findByText("The review is on Friday. Maya joins.");
    });

    it("failed: the failure alert with Retry", async () => {
      render(<ResearchView client={scriptedClient(() => Promise.resolve(live({ status: "failed", answer: null, cited: [], route: null })))} initialQuery="q" />);
      expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't research that. Try again.");
    });
  });

  it("shows a skeleton while researching", async () => {
    render(<ResearchView client={scriptedClient(() => new Promise(() => undefined))} initialQuery="Where is the Q3 plan?" />);
    expect(await screen.findByLabelText("Researching")).toBeInTheDocument();
    expect(screen.getByText("Where is the Q3 plan?")).toBeInTheDocument();
  });

  it("on a transport failure shows the alert without the raw error, and Retry asks again", async () => {
    const client = scriptedClient(() => Promise.reject(new Error("bridge down")), () => Promise.resolve(live()));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<ResearchView client={client} initialQuery="When is the review?" />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't research that. Try again.");
    expect(alert).not.toHaveTextContent("bridge down");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await screen.findByText("The review is on Friday. Maya joins.");
    expect(client.ask.mock.calls[1]![0]).toEqual({ question: "When is the review?" });
  });

  it("a result the bridge mangles counts as a failure, never renders", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<ResearchView client={scriptedClient(() => Promise.resolve({ ...live(), sources: "nope" }))} initialQuery="q" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't research that. Try again.");
  });

  it("Cancel stops the request and puts the question back", async () => {
    const client = scriptedClient(() => new Promise(() => undefined));
    render(<ResearchView client={client} initialQuery="Where is the Q3 plan?" />);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect((client.ask.mock.calls[0]![1] as AbortSignal).aborted).toBe(true);
    expect(screen.queryByLabelText("Researching")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Ask a research question" })).toHaveValue("Where is the Q3 plan?");
  });

  it("past the deadline shows No answer with Retry, and aborts the request", async () => {
    const client = scriptedClient(() => new Promise(() => undefined), () => Promise.resolve(RESEARCH_FIXTURE_RESULT));
    render(<ResearchView client={client} initialQuery={RESEARCH_FIXTURE_QUESTION} deadlineMs={30} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("No answer");
    expect((client.ask.mock.calls[0]![1] as AbortSignal).aborted).toBe(true);
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByText(FIGMA_PROSE)).toBeInTheDocument());
  });

  it("ignores a late answer after the deadline", async () => {
    let settle!: (result: unknown) => void;
    render(<ResearchView client={scriptedClient(() => new Promise((resolve) => { settle = resolve; }))} initialQuery="q" deadlineMs={20} />);
    await screen.findByRole("alert");
    await act(async () => { settle(live()); });
    expect(screen.queryByText("The review is on Friday. Maya joins.")).not.toBeInTheDocument();
  });
});

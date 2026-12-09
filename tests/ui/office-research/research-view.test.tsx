// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BRAIN_ASK_TIMEOUT_MS } from "../../../packages/contracts/src/brain/index";
import { BrainRequestError } from "../../../packages/ui/src/brain/brain-client";
import { ResearchView } from "../../../packages/ui/src/office-research/ResearchView";
import {
  createFixtureResearchClient,
  RESEARCH_DEADLINE_MS,
  RESEARCH_FIGMA_PRESENTATION,
  RESEARCH_FIXTURE_QUESTION,
  RESEARCH_FIXTURE_RESULT,
  type ResearchClient,
  type ResearchResult,
} from "../../../packages/ui/src/office-research/research-model";

void React;
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const FIGMA_PROSE = "Across 3 sources: the MSA v4 (§7) promises 99.9% monthly uptime with service credits; a Sep email from Rosa asked for 99.95%, which we declined; ticket OPS-188 tracks two outages in Nov (total 41 min, within SLA).";
const LIVE_PROSE = "The review is on Friday. Maya joins.";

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

const never = () => new Promise<never>(() => undefined);

/** `Pick<BrainClient, "ask" | "askSources">` scripted per call; askSources never answers unless given. */
function scripted(asks: Array<() => Promise<unknown>>, sources: () => Promise<unknown> = never) {
  let call = 0;
  const ask = vi.fn((_request: unknown) => asks[Math.min(call++, asks.length - 1)]!());
  const askSources = vi.fn((_request: unknown) => sources());
  return { ask, askSources } as unknown as ResearchClient & { ask: typeof ask; askSources: typeof askSources };
}

const searched = () => screen.getByRole("region", { name: "Searched" });
const rows = () => within(searched()).queryAllByRole("listitem");
const input = () => screen.getByRole("textbox", { name: "Ask a research question" });

async function askFixture() {
  render(<ResearchView client={createFixtureResearchClient({ delayMs: 0 })} presentation={RESEARCH_FIGMA_PRESENTATION} />);
  fireEvent.change(input(), { target: { value: RESEARCH_FIXTURE_QUESTION } });
  fireEvent.keyDown(input(), { key: "Enter" });
  await screen.findByText(FIGMA_PROSE);
}

describe("ResearchView (38.7 Research, WS-7 BrainAsk)", () => {
  it("keeps the whole surface out of session replay", () => {
    render(<ResearchView client={scripted([never])} />);
    expect(screen.getByRole("region", { name: "Research" })).toHaveClass("ph-no-capture");
  });

  it("starts on the first-run state with the shared prompt input", () => {
    render(<ResearchView client={scripted([never])} />);
    expect(screen.getByText("Files, mail and connected knowledge")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Ask across your work" })).toBeInTheDocument();
    expect(input().closest(".prompt-card")).not.toBeNull();
    expect(screen.queryByText("Sample answer")).not.toBeInTheDocument();
  });

  it("uses WS-7's 30 s ask timeout as its deadline", () => {
    expect(RESEARCH_DEADLINE_MS).toBe(BRAIN_ASK_TIMEOUT_MS);
  });

  it("renders the Figma answer from the seeded fixture and marks it as a sample", async () => {
    await askFixture();
    expect(screen.getByText("Sample answer")).toBeInTheDocument();
    expect(screen.getByText(RESEARCH_FIXTURE_QUESTION)).toBeInTheDocument();
    expect(screen.getByText("Opus 5 · 14s")).toBeInTheDocument();
    const chips = within(screen.getByRole("list", { name: "Citations" })).getAllByRole("button");
    expect(chips.map((chip) => chip.textContent)).toEqual(["MSA v4 §7", "Email · Sep 14", "OPS-188"]);
    expect(rows().map((row) => row.textContent)).toEqual([
      "Acme-MSA-v4.docxOrg drive", "12 emails with RosaMail", "OPS-188, OPS-190Jira", "Uptime policyNotion",
    ]);
    expect(within(searched()).getByText("Agentic retrieval: plans queries, reads, and cites every claim.")).toBeInTheDocument();
  });

  it("draws the Mail, Jira and Notion marks from the shared MCP catalog", async () => {
    await askFixture();
    expect(rows().map((row) => row.querySelector("[data-mark]")?.getAttribute("data-mark") ?? null)).toEqual([null, "gmail", "jira", "notion"]);
  });

  it("asks WS-7 with { question, scope } through ask and askSources", async () => {
    const client = scripted([() => Promise.resolve(live())]);
    render(<ResearchView client={client} initialQuery="When is the review?" />);
    await screen.findByText(LIVE_PROSE);
    expect(client.ask).toHaveBeenCalledWith({ question: "When is the review?", scope: { kind: "all" } });
    expect(client.askSources).toHaveBeenCalledWith({ question: "When is the review?", scope: { kind: "all" } });
  });

  it("shows the retrieved sources while the answer is still on its way", async () => {
    const client = scripted([never], () => Promise.resolve({ sources: live().sources, searched: { note: 312 } }));
    render(<ResearchView client={client} initialQuery="q" />);
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.getByLabelText("Researching")).toBeInTheDocument();
    expect(within(searched()).getByText("312 notes searched")).toBeInTheDocument();
  });

  it("renders a live result: chips from the [n] markers, real source rows, searched count", async () => {
    render(<ResearchView client={scripted([() => Promise.resolve(live())])} initialQuery="When is the review?" />);
    await screen.findByText(LIVE_PROSE);
    expect(screen.getByText("Matrix AI · 2s")).toBeInTheDocument();
    const chips = within(screen.getByRole("list", { name: "Citations" })).getAllByRole("button");
    expect(chips.map((chip) => chip.textContent)).toEqual(["Project review", "Email · Sep 14"]);
    expect(rows().map((row) => row.textContent)).toEqual(["Project reviewNote", "Re: onboardingMail", "Q4 renewalsSubscriptions"]);
    expect(within(searched()).getByText("312 notes searched")).toBeInTheDocument();
    expect(within(searched()).queryByText(/Google/)).not.toBeInTheDocument();
  });

  it("says how many Google snippets were held back", async () => {
    render(<ResearchView client={scripted([() => Promise.resolve(live({ scope: { searched: { note: 3 }, droppedGoogle: 2 } }))])} initialQuery="q" />);
    expect(await within(searched()).findByText("2 Google snippets were not sent to Matrix AI.")).toBeInTheDocument();
  });

  it("hides the route line when no model was called", async () => {
    render(<ResearchView client={scripted([() => Promise.resolve(live({ route: null }))])} initialQuery="q" />);
    await screen.findByText(LIVE_PROSE);
    expect(screen.queryByText(/ · \d/)).not.toBeInTheDocument();
  });

  describe("citation chips", () => {
    it("toggle their source's highlight and scroll it into view", async () => {
      const scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView;
      await askFixture();
      const chip = screen.getByRole("button", { name: "Email · Sep 14" });
      fireEvent.click(chip);
      expect(rows()[1]).toHaveAttribute("aria-current", "true");
      expect(chip).toHaveAttribute("aria-pressed", "true");
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(rows()[1]);
      expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
      fireEvent.click(chip);
      expect(rows()[1]).not.toHaveAttribute("aria-current");
      expect(chip).toHaveAttribute("aria-pressed", "false");
    });

    it("move the highlight to another source", async () => {
      Element.prototype.scrollIntoView = vi.fn();
      await askFixture();
      fireEvent.click(screen.getByRole("button", { name: "Email · Sep 14" }));
      fireEvent.click(screen.getByRole("button", { name: "OPS-188" }));
      expect(rows()[2]).toHaveAttribute("aria-current", "true");
      expect(rows()[1]).not.toHaveAttribute("aria-current");
    });
  });

  describe("copy", () => {
    it("copies the answer prose", async () => {
      const writeText = vi.fn(() => Promise.resolve());
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      await askFixture();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy answer" })); });
      expect(writeText).toHaveBeenCalledWith(FIGMA_PROSE);
      expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
    });

    it("says so when copying fails", async () => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("denied")) }, configurable: true });
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      await askFixture();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Copy answer" })); });
      expect(screen.getByRole("button", { name: "Couldn't copy" })).toBeInTheDocument();
    });

    it("hides the copy button when the clipboard is unavailable", async () => {
      Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
      await askFixture();
      expect(screen.queryByRole("button", { name: "Copy answer" })).not.toBeInTheDocument();
    });
  });

  it("names the tab after the topic once answered", async () => {
    const onTitleChange = vi.fn();
    render(<ResearchView client={createFixtureResearchClient({ delayMs: 0 })} presentation={RESEARCH_FIGMA_PRESENTATION}
      initialQuery={RESEARCH_FIXTURE_QUESTION} onTitleChange={onTitleChange} />);
    await screen.findByText(FIGMA_PROSE);
    expect(onTitleChange).toHaveBeenLastCalledWith("Research · Acme uptime");
  });

  describe("every WS-7 status", () => {
    it("no_sources: nothing matched, no answer, no chips", async () => {
      render(<ResearchView client={scripted([() => Promise.resolve(live({ status: "no_sources", answer: null, cited: [], sources: [], route: null }))])} initialQuery="q" />);
      expect(await screen.findByText("Nothing you can search matched that question.")).toBeInTheDocument();
      expect(screen.queryByRole("list", { name: "Citations" })).not.toBeInTheDocument();
      expect(within(searched()).getByText("No sources matched.")).toBeInTheDocument();
    });

    it("ungrounded: says so and keeps the closest sources", async () => {
      render(<ResearchView client={scripted([() => Promise.resolve(live({ status: "ungrounded", answer: null, cited: [] }))])} initialQuery="q" />);
      expect(await screen.findByText("Couldn't ground an answer in your sources. The closest matches are under Searched.")).toBeInTheDocument();
      expect(rows()).toHaveLength(3);
    });

    it("no_route: points to Agents & providers", async () => {
      const onOpenSettings = vi.fn();
      render(<ResearchView client={scripted([() => Promise.resolve(live({ status: "no_route", answer: null, cited: [], route: null }))])} initialQuery="q" onOpenSettings={onOpenSettings} />);
      expect(await screen.findByText(/Answering needs an AI route/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Open Agents & providers" }));
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
    });

    it("timed_out: Answer timed out with Retry", async () => {
      const client = scripted([() => Promise.resolve(live({ status: "timed_out", answer: null, cited: [] })), () => Promise.resolve(live())]);
      render(<ResearchView client={client} initialQuery="q" />);
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Answer timed out");
      fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
      await screen.findByText(LIVE_PROSE);
    });

    it("failed: Couldn't research that right now, with Retry", async () => {
      render(<ResearchView client={scripted([() => Promise.resolve(live({ status: "failed", answer: null, cited: [], route: null }))])} initialQuery="q" />);
      expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't research that right now");
    });
  });

  it("shows WS-7's own copy for a Brain request error, never the raw error", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<ResearchView client={scripted([() => Promise.reject(new BrainRequestError(503, "unavailable"))])} initialQuery="q" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Brain isn't available right now.");
  });

  it("on a transport failure shows the generic alert, and Retry asks again and moves focus to the answer", async () => {
    const client = scripted([() => Promise.reject(new Error("bridge down")), () => Promise.resolve(live())]);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<ResearchView client={client} initialQuery="When is the review?" />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't research that right now");
    expect(alert).not.toHaveTextContent("bridge down");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(screen.getByRole("region", { name: "Research answer" })).toHaveFocus();
    await screen.findByText(LIVE_PROSE);
    expect(client.ask).toHaveBeenCalledTimes(2);
  });

  it("a result the bridge mangles counts as a failure, never renders", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<ResearchView client={scripted([() => Promise.resolve({ ...live(), sources: "nope" })])} initialQuery="q" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't research that right now");
  });

  describe("stopping", () => {
    it("Stop ends the request, ignores its late answer, puts the question back and focuses the input", async () => {
      let settle!: (value: unknown) => void;
      const client = scripted([() => new Promise((resolve) => { settle = resolve; })]);
      render(<ResearchView client={client} initialQuery="Where is the Q3 plan?" />);
      fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
      expect(screen.queryByLabelText("Researching")).not.toBeInTheDocument();
      expect(input()).toHaveValue("Where is the Q3 plan?");
      await waitFor(() => expect(input()).toHaveFocus());
      await act(async () => { settle(live()); });
      expect(screen.queryByText(LIVE_PROSE)).not.toBeInTheDocument();
    });

    it("Escape stops a running request", async () => {
      render(<ResearchView client={scripted([never])} initialQuery="Where is the Q3 plan?" />);
      await screen.findByLabelText("Researching");
      fireEvent.keyDown(input(), { key: "Escape" });
      expect(screen.queryByLabelText("Researching")).not.toBeInTheDocument();
    });

    it("keeps a draft typed while the request ran", async () => {
      render(<ResearchView client={scripted([never])} initialQuery="Where is the Q3 plan?" />);
      fireEvent.change(input(), { target: { value: "and the Q4 plan?" } });
      fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
      expect(input()).toHaveValue("and the Q4 plan?");
    });
  });

  it("past the deadline shows Answer timed out with Retry", async () => {
    const client = scripted([never, () => Promise.resolve(RESEARCH_FIXTURE_RESULT)]);
    render(<ResearchView client={client} initialQuery={RESEARCH_FIXTURE_QUESTION} deadlineMs={30} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Answer timed out");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByText(FIGMA_PROSE)).toBeInTheDocument());
  });

  it("ignores a late answer after the deadline", async () => {
    let settle!: (result: unknown) => void;
    render(<ResearchView client={scripted([() => new Promise((resolve) => { settle = resolve; })])} initialQuery="q" deadlineMs={20} />);
    await screen.findByRole("alert");
    await act(async () => { settle(live()); });
    expect(screen.queryByText(LIVE_PROSE)).not.toBeInTheDocument();
  });
});

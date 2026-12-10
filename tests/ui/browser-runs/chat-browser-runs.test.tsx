// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import {
  AgentBrowserTab, ApprovalCard, BrowserHandoffCard, BrowserRunsSurface, BrowserSettingsPage, ChatBrowserRuns, ChatBrowserRunsSlot, OverlayBrowserRun, RunCard, bindBrowserRunNavigation, bindBrowserRunsClient, createBrowserRunsFixtureClient, studioBrowserRunNavigation,
} from "../../../packages/ui/src/browser-runs/index.js";
import { AgentBrowserPanel } from "../../../packages/ui/src/browser-runs/AgentBrowserPanel.js";
import { studioHost } from "../../../packages/ui/src/studio/registry/studio-host.js";
import { renderHook } from "@testing-library/react";
import { showRunInAgentPanel, useAgentPanelRun } from "../../../packages/ui/src/browser-runs/run-focus.js";
import { computerIdentityStore, setComputerName } from "../../../packages/ui/src/studio/computers/computer-identity-store.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(cleanup);

function mount(chatId: string, extra: Partial<React.ComponentProps<typeof ChatBrowserRuns>> = {}) {
  const client = createBrowserRunsFixtureClient({ now });
  render(<ChatBrowserRuns client={client} chatId={chatId} refreshMs={0} onWatch={vi.fn()} onOpenInBrowser={vi.fn()} onOpenRunWindow={vi.fn()} {...extra} />);
  return client;
}

describe("Chat run card (84.1)", () => {
  it("shows the run inline with where it runs, the live view and Watch / Take control / Stop", async () => {
    const onWatch = vi.fn();
    mount("chat-flights", { onWatch });
    const card = await screen.findByTestId("browser-run-card");
    expect(within(card).getByText("Browsing united.com")).toBeTruthy();
    expect(within(card).getByText("codex · Main computer · Agents profile")).toBeTruthy();
    // Fault: 84.1 browsing run card in Chat lacks Figma's "Working for … · 6 steps" collapsible disclosure.
    const disclosure = screen.getByRole("button", { name: /^Working for .* · 6 steps$/ });
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("browser-run-card")).toBeNull();
    fireEvent.click(disclosure);
    expect(screen.getByTestId("browser-run-card")).toBeTruthy();
    const reopened = screen.getByTestId("browser-run-card");
    expect(within(reopened).getByText("united.com/en/us/fsr/choose-flights")).toBeTruthy();
    expect(within(reopened).getByText("Step 6 · click “Select” on United 1528")).toBeTruthy();
    fireEvent.click(within(reopened).getByRole("button", { name: "Watch" }));
    expect(onWatch).toHaveBeenCalledWith(expect.objectContaining({ runId: "run-flights" }));
    expect(within(reopened).getByRole("button", { name: "Take control" })).toBeTruthy();
  });

  // Fault: a host binds the gateway after first render and the Chat keeps showing the fixture.
  // Fault: before a host binds the gateway (Electron connecting, signed out) the Chat shows the fixture's
  // fake "Pay $412.30" approval and accepts fake writes.
  it("shows nothing until a host binds the gateway client, then reloads from it", async () => {
    const { container } = render(<ChatBrowserRunsSlot chatId="chat-flights" />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(container.innerHTML).toBe("");
    let unbind = () => undefined as void;
    act(() => { unbind = bindBrowserRunsClient(createBrowserRunsFixtureClient({ now })); });
    expect(await screen.findByTestId("browser-run-card")).toBeTruthy();
    act(() => unbind());
    await waitFor(() => expect(screen.queryByTestId("browser-run-card")).toBeNull());
  });

  it("says browser use is unavailable on the panel, the runs tab and Settings while unbound", () => {
    render(<><AgentBrowserTab context={{ computerId: "computer:primary" } as never} /><BrowserRunsSurface /><BrowserSettingsPage context={{} as never} /></>);
    expect(screen.getAllByText("Browser use is unavailable")).toHaveLength(3);
    expect(screen.queryByText("Pay $412.30 · 1 ticket")).toBeNull();
  });

  it("renders nothing for a Chat that never browsed", async () => {
    const { container } = render(<ChatBrowserRuns client={createBrowserRunsFixtureClient({ now })} chatId="chat-none" refreshMs={0} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.innerHTML).toBe("");
  });
});

describe("Chat · risky step asks first (84.2)", () => {
  it("names the site, the fields with sensitive values hidden and the reason; Approve continues", async () => {
    mount("chat-booking");
    const approval = await screen.findByTestId("browser-approval");
    expect(within(approval).getByText("codex wants to submit a form")).toBeTruthy();
    expect(within(approval).getByText("Booking details · united.com")).toBeTruthy();
    expect(within(approval).getByText("Hamed M.")).toBeTruthy();
    // Fault: a sensitive value reaches the card.
    const email = within(approval).getByText("Email").parentElement!;
    expect(within(email).getByText("hidden")).toBeTruthy();
    expect(within(approval).getByText("Reason: sends the filled booking form.")).toBeTruthy();
    expect(within(approval).getByRole("button", { name: "Approve for this chat" })).toBeTruthy();
    fireEvent.click(within(approval).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.queryByTestId("browser-approval")).toBeNull());
    expect(screen.getByTestId("browser-run-card").getAttribute("data-state")).toBe("browsing");
  });

  it("Review focuses the approval, and ⌘↵ approves from it", async () => {
    mount("chat-booking");
    const card = await screen.findByTestId("browser-run-card");
    fireEvent.click(within(card).getByRole("button", { name: "Review" }));
    const approval = screen.getByTestId("browser-approval");
    expect(document.activeElement).toBe(approval);
    fireEvent.keyDown(approval, { key: "Enter", metaKey: true });
    await waitFor(() => expect(screen.queryByTestId("browser-approval")).toBeNull());
  });

  // Figma 84.3 (WS-3 + WS-9, t1jb): Review sits beside the panel's Agent browser tab. It opens the right
  // panel there, on this chat's run (not the computer's newest one), and still focuses the approval.
  it("Review opens the right panel's Agent browser tab on this run", async () => {
    const openRightPanel = vi.fn();
    const release = studioHost.bind({ openTab: vi.fn(), openRightPanel } as never);
    try {
      const client = mount("chat-booking");
      const panel = within(render(<AgentBrowserPanel client={client} computerId="computer:primary" refreshMs={0} />).container);
      // Without a Review, the panel follows the computer's newest active run (run-flights, choose-flights).
      await panel.findByTestId("browser-control-bar");
      const card = await screen.findByTestId("browser-run-card");
      fireEvent.click(within(card).getByRole("button", { name: "Review" }));
      expect(openRightPanel).toHaveBeenCalledWith("agent-browser");
      expect(document.activeElement).toBe(screen.getByTestId("browser-approval"));
      expect(await panel.findByText("united.com/en/us/book/traveler-info")).toBeTruthy();
      expect(panel.queryByText("united.com/en/us/fsr/choose-flights")).toBeNull();
    } finally {
      release?.();
    }
  });
});

// Figma 84.1: an agent browses in a Chat; the right panel follows that Chat's run (no Review needed while it browses).
describe("Agent browser panel follows the open Chat's run (84.1)", () => {
  it("points the panel at the Chat's active run when the Chat shows it", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const panel = within(render(<AgentBrowserPanel client={client} computerId="computer:primary" refreshMs={0} />).container);
    await panel.findByTestId("browser-control-bar");
    render(<ChatBrowserRuns client={client} chatId="chat-booking" refreshMs={0} onWatch={vi.fn()} />);
    expect(await panel.findByText("united.com/en/us/book/traveler-info")).toBeTruthy();
    cleanup();
    const panel2 = within(render(<AgentBrowserPanel client={client} computerId="computer:primary" refreshMs={0} />).container);
    render(<ChatBrowserRuns client={client} chatId="chat-flights" refreshMs={0} onWatch={vi.fn()} />);
    expect(await panel2.findByText("united.com/en/us/fsr/choose-flights")).toBeTruthy();
  });
});

// t1jb (#28b): the panel never shows another Chat's run. A Chat whose run is finished, stopped or not on this
// computer leaves the panel empty, as Figma 84.6-84.8 show.
describe("Agent browser panel shows only the open Chat's run", () => {
  it("is empty for a Chat with no active run, instead of following the computer's newest run", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const panel = within(render(<AgentBrowserPanel client={client} computerId="computer:primary" refreshMs={0} />).container);
    await panel.findByTestId("browser-control-bar");
    render(<ChatBrowserRuns client={client} chatId="chat-done" refreshMs={0} onWatch={vi.fn()} />);
    expect(await panel.findByText("No agent is browsing for this chat")).toBeTruthy();
    expect(panel.queryByTestId("browser-control-bar")).toBeNull();
    expect(panel.queryByText("united.com/en/us/fsr/choose-flights")).toBeNull();
  });

  // Fault (#28e 84.8 on QA): the Chat's active run is on another computer (the QA Laptop), the panel lists this
  // computer's runs only, misses it and falls back to another Chat's live run (claude's sign-in).
  it("is empty when the Chat's active run is on another computer, instead of another Chat's run here", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    // The panel starts on this computer's own live run (another Chat's), whatever an earlier test left requested.
    act(() => showRunInAgentPanel("run-2fa"));
    const panel = within(render(<AgentBrowserPanel client={client} computerId="computer:build-server" refreshMs={0} />).container);
    await panel.findByTestId("browser-control-bar");
    const chat = within(render(<ChatBrowserRuns client={client} chatId="chat-booking" refreshMs={0} onWatch={vi.fn()} />).container);
    // Once the Chat shows its run it has named it to the panel; judge the settled panel, not a loading moment.
    await chat.findByTestId("browser-run-card");
    await waitFor(() => expect(panel.queryByTestId("browser-control-bar")).toBeNull());
    // ui-review: "No agent is browsing" would be untrue; the panel names the computer the Chat's run is on.
    expect(await panel.findByText("This chat's agent uses Main computer")).toBeTruthy();
    expect(panel.queryByText("No agent is browsing for this chat")).toBeNull();
  });

  // t1jb: the computer is named like everywhere else (the identity-store name over the inventory label, e56e24cec1),
  // not from the run row's copy of the name.
  it("names the other computer by its Studio display name", async () => {
    const stored = new Map<string, string>();
    computerIdentityStore.bindLocal({ storage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); } } });
    expect(await setComputerName("computer:primary", "Studio box")).toEqual({ ok: true });
    try {
      const client = createBrowserRunsFixtureClient({ now });
      act(() => showRunInAgentPanel("run-booking"));
      const panel = within(render(<AgentBrowserPanel client={client} computerId="computer:build-server" refreshMs={0} />).container);
      expect(await panel.findByText("This chat's agent uses Studio box")).toBeTruthy();
    } finally {
      await setComputerName("computer:primary", null);
    }
  });

  // ui-review nit: a run this computer never lists must not leave the panel loading and polling forever.
  it("stops waiting for a run this computer never lists and shows the Chat's empty state", async () => {
    const base = createBrowserRunsFixtureClient({ now });
    const list = vi.fn(async (...args: Parameters<typeof base.list>) => ({ ...(await base.list(...args)), runs: [] }));
    act(() => showRunInAgentPanel("run-flights"));
    const panel = within(render(<AgentBrowserPanel client={{ ...base, list }} computerId="computer:primary" refreshMs={5} />).container);
    expect(await panel.findByText("No agent is browsing for this chat", {}, { timeout: 2000 })).toBeTruthy();
    const calls = list.mock.calls.length;
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
    expect(list.mock.calls.length).toBe(calls);
  });

  // ui-review: the panel only polls while its list has an active run, so a Chat's just-started run that the
  // first list missed stayed hidden. It keeps polling while the Chat's run is absent from this computer's list.
  it("picks up the Chat's run once this computer lists it, even with no other active run here", async () => {
    const base = createBrowserRunsFixtureClient({ now });
    let listed = false;
    const client = { ...base, list: async (...args: Parameters<typeof base.list>) => {
      const page = await base.list(...args);
      return listed ? page : { ...page, runs: [] };
    } };
    act(() => showRunInAgentPanel("run-flights"));
    const panel = within(render(<AgentBrowserPanel client={client} computerId="computer:primary" refreshMs={40} />).container);
    // A few poll intervals with the run unlisted: no run shows, and it isn't called another computer's.
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(panel.queryByTestId("browser-control-bar")).toBeNull();
    expect(panel.queryByText(/This chat's agent uses/)).toBeNull();
    listed = true;
    expect(await panel.findByText("united.com/en/us/fsr/choose-flights", {}, { timeout: 2000 })).toBeTruthy();
  });
});

// UI review nit: Review on the same run again is a new request, so it replaces a pin chosen in the panel since.
describe("Agent browser review requests", () => {
  it("publishes a new request each time, even for the same run", () => {
    const seen = renderHook(() => useAgentPanelRun());
    act(() => showRunInAgentPanel("run-booking"));
    const first = seen.result.current;
    act(() => showRunInAgentPanel("run-booking"));
    expect(seen.result.current?.runId).toBe("run-booking");
    expect(seen.result.current).not.toBe(first);
  });
});

describe("Chat · purchase asks once with the amount (84.3)", () => {
  // Fault: "Approve for this chat" on a purchase lets one tap authorize every later payment.
  it("offers Approve once and never a chat-wide grant", async () => {
    mount("chat-book-nyc");
    const approval = await screen.findByTestId("browser-approval");
    expect(within(approval).getByText("Pay $412.30 · 1 ticket")).toBeTruthy();
    expect(within(approval).getByText("$412.30 USD")).toBeTruthy();
    expect(within(approval).getByRole("button", { name: "Approve once" })).toBeTruthy();
    expect(within(approval).queryByRole("button", { name: "Approve for this chat" })).toBeNull();
    expect(within(screen.getByTestId("browser-run-card")).getByText("the rabbit · Main computer · Agents profile")).toBeTruthy();
  });
});

describe("Chat · sign-in, 2FA or CAPTCHA hand to the owner (84.5)", () => {
  it("shows only Take control and Stop, with the step hidden from the agent", async () => {
    mount("chat-repo-audit");
    const card = await screen.findByTestId("browser-run-card");
    expect(within(card).getByText("Verification needed")).toBeTruthy();
    expect(within(card).getByText("2FA required · hidden from agent")).toBeTruthy();
    expect(within(card).getAllByRole("button").map((button) => button.textContent)).toEqual(["Take control", "Stop"]);
    expect(screen.queryByTestId("browser-approval")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Take control" }));
    expect(await within(await screen.findByTestId("browser-run-card")).findByText("You have control")).toBeTruthy();
  });
});

describe("Chat · finished (84.6)", () => {
  it("shows the result panel with the last four steps, the result and the touched sites", async () => {
    mount("chat-done");
    const result = await screen.findByTestId("browser-run-result");
    expect(within(result).getByText("Fare held · United 1528 · until Dec 9, 11:59 pm")).toBeTruthy();
    expect(within(result).getByText("Confirmation HX42QZ · $412.30 due at booking")).toBeTruthy();
    expect(await within(result).findAllByTestId("browser-step")).toHaveLength(4);
    expect(within(result).getByText(/^Step 14 · “Hold fare”/)).toBeTruthy();
    expect(screen.getByText("Done · 14 steps · 2m 10s")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Worked for 2m 10s · 14 steps" })).toBeTruthy();
    expect(screen.getByText("united.com · submitted 1 form")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open in Browser" })).toBeTruthy();
  });

  // Fault: ChatBrowserRunsSlot omits onOpenInBrowser from bound Studio navigation, so 84.6 shows Steps without Open in Browser.
  it("wires Open in Browser beside Steps through ChatBrowserRunsSlot when Studio navigation is bound", async () => {
    const unbindClient = bindBrowserRunsClient(createBrowserRunsFixtureClient({ now }));
    const unbindNav = bindBrowserRunNavigation(studioBrowserRunNavigation);
    try {
      render(<ChatBrowserRunsSlot chatId="chat-done" />);
      const card = await screen.findByTestId("browser-run-card");
      expect(within(card).getByRole("button", { name: "Open in Browser" })).toBeTruthy();
      expect(within(card).getByRole("button", { name: "Steps" })).toBeTruthy();
    } finally {
      unbindNav();
      unbindClient();
    }
  });
});

describe("Chat · failed, stopped and queued (84.7)", () => {
  const target = { chatId: "chat-expenses", turnId: "cturn_expenses", runId: "turn-6", busy: false };

  it("says what did not happen, offers Retry, and shows the queued run waiting for a window", async () => {
    const start = vi.fn(async () => true);
    mount("chat-expenses", { retry: { target, start } });
    const cards = await screen.findAllByTestId("browser-run-card");
    expect(cards.map((card) => card.getAttribute("data-state"))).toEqual(["failed", "queued"]);
    expect(within(cards[0]!).getByText("Failed")).toBeTruthy();
    expect(within(cards[0]!).getByText("Timed out (3 tries) · form not submitted")).toBeTruthy();
    fireEvent.click(within(cards[0]!).getByRole("button", { name: "Retry" }));
    expect(start).toHaveBeenCalledWith("cturn_expenses");
    expect(within(cards[1]!).getByText("Waiting to browse vercel.com")).toBeTruthy();
    expect(within(cards[1]!).getByText("2/2 windows busy · queued next")).toBeTruthy();
    expect(within(cards[1]!).queryByTestId("browser-live-view")).toBeNull();
  });

  // #28f 84.7 (t1jb): the Chat hosts' slot never wired Retry, so QA's failed card had only Open in Browser. The slot
  // takes the Chat's retry-turn action and Retry re-runs the turn that started the run.
  it("retries the run's Chat turn from the slot the Chat hosts mount", async () => {
    const start = vi.fn(async () => true);
    const client = createBrowserRunsFixtureClient({ now });
    let unbind = () => {};
    act(() => { unbind = bindBrowserRunsClient(client); });
    try {
      render(<ChatBrowserRunsSlot chatId="chat-expenses" retry={{ target, start }} />);
      const cards = await screen.findAllByTestId("browser-run-card");
      fireEvent.click(within(cards[0]!).getByRole("button", { name: "Retry" }));
      expect(start).toHaveBeenCalledWith("cturn_expenses");
    } finally {
      act(() => unbind());
    }
  });

  it("shows a pending retry, admits one click across cards, and says when Chat refuses", async () => {
    const admission = Promise.withResolvers<boolean>();
    const start = vi.fn(() => admission.promise);
    const client = createBrowserRunsFixtureClient({ now });
    const failed = (await client.list({ chatId: target.chatId })).runs.find((run) => run.state === "failed")!;
    const duplicate = { ...failed, runId: "another-browser-run-from-the-same-attempt" };
    vi.spyOn(client, "list").mockResolvedValue({ runs: [failed, duplicate], nextCursor: null });
    render(<ChatBrowserRuns client={client} chatId={target.chatId} refreshMs={0}
      onOpenInBrowser={vi.fn()} retry={{ target, start }} />);
    const cards = await screen.findAllByTestId("browser-run-card");
    const first = within(cards[0]!).getByRole("button", { name: "Retry" });
    const second = within(cards[1]!).getByRole("button", { name: "Retry" });
    act(() => { fireEvent.click(first); fireEvent.click(second); });
    expect(start).toHaveBeenCalledExactlyOnceWith(target.turnId);
    expect((within(cards[0]!).getByRole("button", { name: "Retrying…" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(cards[0]!).getByRole("button", { name: "Open in Browser" }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => admission.resolve(false));
    expect(screen.getByRole("alert").textContent).toBe("Couldn't retry this browser run. Check the Chat and try again.");
    expect((within(cards[0]!).getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps historical and rabbit cards free of Retry and explains when Chat is busy", async () => {
    const start = vi.fn(async () => true);
    const client = createBrowserRunsFixtureClient({ now });
    const failed = (await client.list({ chatId: target.chatId })).runs.find((run) => run.state === "failed")!;
    const historical: BrowserRun = { ...failed, runId: "historical", actor: { kind: "chat_agent", chatId: target.chatId, turnId: "run_historical", harness: "codex" } };
    const turnOnly: BrowserRun = { ...historical, runId: "without-attempt", actor: { kind: "chat_agent", chatId: target.chatId, turnId: target.turnId, harness: "codex" } };
    const rabbit: BrowserRun = { ...failed, runId: "rabbit", actor: { kind: "matrix_rabbit", rabbitId: "rabbit_1", chatId: target.chatId, turnId: target.turnId } };
    vi.spyOn(client, "list").mockResolvedValue({ runs: [historical, turnOnly, rabbit, failed], nextCursor: null });
    render(<ChatBrowserRuns client={client} chatId={target.chatId} refreshMs={0}
      onOpenInBrowser={vi.fn()} retry={{ target: { ...target, busy: true }, start }} />);
    const cards = await screen.findAllByTestId("browser-run-card");
    expect(within(cards[0]!).queryByRole("button", { name: "Retry" })).toBeNull();
    expect(within(cards[1]!).queryByRole("button", { name: "Retry" })).toBeNull();
    expect(within(cards[2]!).queryByRole("button", { name: "Retry" })).toBeNull();
    expect((within(cards[3]!).getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(cards[3]!).getByText("Wait for the current Chat run to finish.")).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
  });

  // Fault: a host with no retry path shows a Retry button that does nothing.
  it("hides actions the host cannot perform", async () => {
    render(<ChatBrowserRuns client={createBrowserRunsFixtureClient({ now })} chatId="chat-expenses" refreshMs={0} />);
    const cards = await screen.findAllByTestId("browser-run-card");
    expect(within(cards[0]!).queryByRole("button", { name: "Retry" })).toBeNull();
    expect(within(cards[0]!).queryByRole("button", { name: "Open in Browser" })).toBeNull();
  });
});

describe("Chat · first browser task on a computer (84.8)", () => {
  it("asks once per computer; Allow starts the run and the hint links Settings › Browser", async () => {
    const onOpenSettings = vi.fn();
    const client = mount("chat-compare", { onOpenSettings });
    const card = await screen.findByTestId("browser-run-card");
    expect(within(card).getByText("Allow browser access?")).toBeTruthy();
    expect(within(card).getByText("pi · Main computer · first use")).toBeTruthy();
    expect(within(card).getByText("Uses your Agents profile. Risky steps ask first.")).toBeTruthy();
    // Fault: 84.8 renders Settings › Browser as a padded ghost Button, creating gaps and a stray space before the period.
    const link = screen.getByRole("button", { name: "Settings › Browser" });
    expect(link.classList.contains("bu-inline-link")).toBe(true);
    expect(link.classList.contains("st-btn")).toBe(false);
    expect(link.parentElement?.textContent).toBe("Change anytime in Settings › Browser.");
    fireEvent.click(link);
    expect(onOpenSettings).toHaveBeenCalled();
    fireEvent.click(within(card).getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(screen.getByTestId("browser-run-card").getAttribute("data-state")).toBe("browsing"));
    expect((await client.agentAccess.get({ computerId: "computer:primary" })).state).toBe("allowed");
  });
});

describe("Approval card kinds (84.0 Browser/Approval)", () => {
  const base = { approvalId: "a1", title: "codex wants to sign in", why: null, origin: "github.com", expiresAt: now().toISOString() };

  it("treats a sign-in as a hand-off: Only you, Take control, Skip this site", () => {
    const onDecide = vi.fn();
    render(<ApprovalCard approval={{ ...base, riskClass: "sign_in" }} computerName="Main computer" onDecide={onDecide} onTakeControl={vi.fn()} />);
    expect(screen.getByText("Only you")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Approve/ })).toBeNull();
    fireEvent.keyDown(screen.getByTestId("browser-approval"), { key: "Enter", metaKey: true });
    // Fault: ⌘↵ approves a sign-in, so the agent types credentials.
    expect(onDecide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Skip this site" }));
    expect(onDecide).toHaveBeenCalledWith("not_now");
  });

  // Fault: a purchase whose page fields omit Merchant fabricates "Merchant" from a checkout/payment origin,
  // misleading the approver; label fallback origin "Site" and show "Merchant" only when supplied.
  it("normalizes purchase title with amount, drops duplicate Total, and labels fallback origin as Site (not Merchant)", () => {
    render(
      <ApprovalCard
        approval={{
          ...base,
          title: "the rabbit wants to buy 1 ticket",
          riskClass: "purchase",
          origin: "checkout.stripe.com",
          page: "Checkout",
          amountMinor: 41230,
          currency: "USD",
          fields: [{ label: "Total", value: "$412.30", mono: true }, { label: "Card", value: null }],
        }}
        computerName="Main computer"
        onDecide={vi.fn()}
      />,
    );
    const card = screen.getByTestId("browser-approval");
    expect(within(card).getByText("Pay $412.30 · 1 ticket")).toBeTruthy();
    expect(within(card).getByText("Checkout · checkout.stripe.com")).toBeTruthy();
    expect(within(card).getByText("Amount")).toBeTruthy();
    expect(within(card).getByText("$412.30 USD")).toBeTruthy();
    expect(within(card).queryByText("Total")).toBeNull();
    expect(within(card).getByText("Card")).toBeTruthy();
    expect(within(card).getByText("hidden")).toBeTruthy();
    expect(within(card).queryByText("Merchant")).toBeNull();
    expect(within(card).getByText("Site")).toBeTruthy();
    expect(within(card).getByText("checkout.stripe.com")).toBeTruthy();
    cleanup();

    // When payload explicitly supplies Merchant, show Merchant and do not add an extra Site row.
    render(
      <ApprovalCard
        approval={{
          ...base,
          title: "Pay $412.30 · 1 ticket",
          riskClass: "purchase",
          origin: "checkout.stripe.com",
          page: "Checkout",
          amountMinor: 41230,
          currency: "USD",
          fields: [{ label: "Card", value: null }, { label: "Merchant", value: "United Airlines", mono: true }],
        }}
        computerName="Main computer"
        onDecide={vi.fn()}
      />,
    );
    const explicit = screen.getByTestId("browser-approval");
    expect(within(explicit).getByText("Merchant")).toBeTruthy();
    expect(within(explicit).getByText("United Airlines")).toBeTruthy();
    expect(within(explicit).queryByText("Site")).toBeNull();
  });

  // Fault: Chat RunCard shows a generic task title instead of naming the site ("Browsing example.com" / "Browsed example.org").
  it("names the site on RunCard when a run has a URL", async () => {
    const baseRun = await createBrowserRunsFixtureClient({ now }).get({ runId: "run-booking" });
    render(<RunCard run={{ ...baseRun, title: "Book the 9:40 flight", url: "https://www.example.com/booking/details" }} />);
    expect(screen.getByRole("heading", { name: "Browsing example.com" })).toBeTruthy();
    cleanup();
    render(<RunCard run={{ ...baseRun, state: "failed", title: "Download last month's receipts", url: "https://example.org/receipts" }} />);
    expect(screen.getByRole("heading", { name: "Browsed example.org" })).toBeTruthy();
  });

  it("offers Approve once for a delete", () => {
    render(<ApprovalCard approval={{ ...base, title: "Cancel subscription", riskClass: "delete" }} computerName="Main computer" onDecide={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Approve once" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve for this chat" })).toBeNull();
  });
});

describe("Needs you hand-off and the overlay (84.13, 84.14)", () => {
  it("holds the page, says nothing was submitted, and offers Take control or Stop the run", async () => {
    const run = (await createBrowserRunsFixtureClient({ now }).get({ runId: "run-2fa" })) as BrowserRun;
    const onTakeControl = vi.fn();
    render(<BrowserHandoffCard run={{ ...run, actorLabel: "Ledger" }} actorKind="Employee" onTakeControl={onTakeControl} onStop={vi.fn()} />);
    expect(screen.getByText("Ledger needs 2FA · github.com")).toBeTruthy();
    expect(screen.getByText("Employee")).toBeTruthy();
    expect(screen.getByText(/^Holds until \d\d:\d\d$/)).toBeTruthy();
    expect(screen.getByText(/nothing submitted\.$/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop the run" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Take control" })[0]!);
    expect(onTakeControl).toHaveBeenCalled();
  });

  it("shows the overlay run with its approval and the voice hint, except for purchases", async () => {
    const client = createBrowserRunsFixtureClient({ now });
    const booking = await client.get({ runId: "run-booking" });
    render(<OverlayBrowserRun run={booking} onAction={vi.fn()} onDecide={vi.fn()} />);
    expect(screen.getByTestId("browser-approval")).toBeTruthy();
    expect(screen.getByText("Say “yes” to approve.")).toBeTruthy();
    cleanup();
    render(<OverlayBrowserRun run={await client.get({ runId: "run-pay" })} onAction={vi.fn()} onDecide={vi.fn()} />);
    // Fault: a purchase approved by voice.
    expect(screen.queryByText("Say “yes” to approve.")).toBeNull();
    cleanup();
    const signIn = { ...booking, approval: { ...booking.approval!, riskClass: "sign_in" as const } };
    render(<OverlayBrowserRun run={signIn} onAction={vi.fn()} onDecide={vi.fn()} />);
    // Fault: the owner is told to say yes to a sign-in only they can do.
    expect(screen.queryByText("Say “yes” to approve.")).toBeNull();
  });

  it("dims the live view on a hand-off so the page reads as hidden from the agent", async () => {
    const run = await createBrowserRunsFixtureClient({ now }).get({ runId: "run-2fa" });
    render(<RunCard run={run} onAction={vi.fn()} />);
    expect(screen.getByTestId("browser-live-view").getAttribute("data-mode")).toBe("hidden");
  });
});

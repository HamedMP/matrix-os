// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BrainEntity, BrainOnboardingState, BrainSuggestion } from "@matrix-os/contracts/brain";
import { HerOnboarding } from "../../../packages/ui/src/brain-onboarding/HerOnboarding";
import { OnboardingRequestError, type OnboardingClient } from "../../../packages/ui/src/brain-onboarding/onboarding-client";
import { registerOnboardingStep } from "../../../packages/ui/src/brain-onboarding/onboarding-steps";
import { HerCompletionOverlayHost } from "../../../packages/ui/src/brain-onboarding/HerCompletionOverlayHost";

void React;
const at = "2026-12-08T03:00:00.000Z";

function fakeClient(options: { notedBy?: BrainOnboardingState["notedBy"]; voiceBrief?: string } = {}) {
  let session: BrainOnboardingState = {
    id: "11111111-1111-4111-8111-111111111111", stage: "hello", revision: 1, noted: [], transcript: [{ role: "matrix", text: "Hi", at }],
    notedBy: options.notedBy ?? { kind: "local_rules", label: "On this computer" }, startedAt: at, expiresAt: at,
  };
  let suggestions: BrainSuggestion[] = [
    { id: "22222222-2222-4222-8222-222222222222", kind: "app", app: "brain-people", title: "People", why: "Keep in touch with Sam.", status: "pending", revision: 1, undoUntil: null },
    { id: "33333333-3333-4333-8333-333333333333", kind: "app", app: "brain-subscriptions", title: "Subscriptions", why: "See what you pay.", status: "pending", revision: 1, undoUntil: null },
  ];
  let learned: BrainEntity[] = [
    { id: "44444444-4444-4444-8444-444444444444", kind: "subscription", status: "candidate", revision: 1, evidence: [],
      data: { name: "Netflix", domain: "netflix.com", amountMinor: 1399, currency: "EUR", cadence: "monthly", nextRenewal: null, lastUsedAt: null } },
    { id: "55555555-5555-4555-8555-555555555555", kind: "subscription", status: "candidate", revision: 1, evidence: [],
      data: { name: "Gym", domain: "gym.example", amountMinor: 3000, currency: "EUR", cadence: "monthly", nextRenewal: null, lastUsedAt: null } },
  ];
  const bump = (patch: Partial<BrainOnboardingState>) => (session = { ...session, ...patch, revision: session.revision + 1 });
  const counts = () => ({
    accepted: suggestions.filter((s) => s.status === "accepted").length,
    declined: suggestions.filter((s) => s.status === "declined").length,
    pending: suggestions.filter((s) => s.status === "pending").length,
  });
  const client: OnboardingClient & { completed: boolean } = {
    completed: false,
    get: async () => session,
    start: async () => session,
    answer: vi.fn(async (_id: string, _rev: number, text: string) => bump({ stage: "life", noted: [...session.noted, { id: `person-${session.noted.length}`, kind: "person", label: text.split(" ")[0]!, detail: null }], transcript: [...session.transcript, { role: "person", text, at }, { role: "matrix", text: "Where do you live?", at }] })),
    updateNoted: vi.fn(async (_id: string, _rev: number, noted) => bump({ noted })),
    advance: vi.fn(async (_id: string, rev: number, stage) => {
      if (rev !== session.revision) throw new OnboardingRequestError(409, "conflict", session);
      return bump({ stage });
    }),
    complete: vi.fn(async () => { client.completed = true; return bump({ stage: "done" }); }),
    confirmLearned: vi.fn(async () => bump({ stage: "suggestions" })),
    retryPersonNotes: vi.fn(async () => ({ notesPending: false })),
    learnedEntities: vi.fn(async () => learned),
    dismissEntity: vi.fn(async (id: string) => { learned = learned.filter((entity) => entity.id !== id); }),
    suggestions: async () => ({ suggestions, counts: counts() }),
    decide: vi.fn(async (id: string, decision) => {
      suggestions = suggestions.map((s) => (s.id !== id ? s : { ...s, revision: s.revision + 1, status: decision === "accept" ? "accepted" : decision === "not_now" ? "declined" : "pending", undoUntil: decision === "undo" ? null : new Date(Date.now() + 5_000).toISOString() }));
      return suggestions.find((s) => s.id === id)!;
    }),
    voice: async () => ({ available: options.voiceBrief ? true : false, briefId: options.voiceBrief ?? null }),
    summary: async () => ({ apps: suggestions.filter((s) => s.status === "accepted").map((s) => ({ app: s.app, title: s.title, path: `apps/${s.app}/index.html` })), notes: 3, noted: session.noted.length, people: 1 }),
  };
  return client;
}

describe("Her completion in the signed-in view host", () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
    HTMLDialogElement.prototype.close ??= function () { this.open = false; };
  });
  afterEach(cleanup);

  it("keeps Done above the view switch and calls the originating Desktop action only on Start", async () => {
    const client = fakeClient();
    await client.complete("s", 1);
    const start = vi.fn(() => true);
    const onClose = vi.fn();
    const onAsk = vi.fn();
    const replacement = vi.fn(() => true);
    const host = (studio: boolean) => <HerCompletionOverlayHost ownerSessionKey="account-a:session-1:build" showDesktop={studio ? start : replacement}>
      {studio ? <HerOnboarding client={client} onClose={onClose} onAsk={onAsk} /> : <main>Desktop view</main>}
    </HerCompletionOverlayHost>;
    const view = render(host(true));
    const overlay = await screen.findByRole("dialog", { name: "Brain setup finished" });
    expect(overlay.closest(".ph-no-capture") ?? overlay.querySelector(".ph-no-capture")).not.toBeNull();
    expect(start).not.toHaveBeenCalled();
    view.rerender(host(false));
    expect(screen.getByText("Desktop view")).toBeInTheDocument();
    fireEvent.click(within(overlay).getByRole("button", { name: "Start using Matrix" }));
    expect(start).toHaveBeenCalledOnce();
    expect(replacement).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onAsk).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Brain setup finished" })).toBeNull();
  });

  it("cannot publish a delayed previous owner's summary to a new host, even after switching back", async () => {
    const client = fakeClient();
    await client.complete("s", 1);
    const summary = await client.summary();
    const deferred = Promise.withResolvers<Awaited<ReturnType<OnboardingClient["summary"]>>>();
    const read = vi.spyOn(client, "summary").mockReturnValue(deferred.promise);
    const first = vi.fn(() => true);
    const next = vi.fn(() => true);
    const onClose = vi.fn();
    const host = (ownerSessionKey: string, showDesktop: () => boolean) => <HerCompletionOverlayHost ownerSessionKey={ownerSessionKey} showDesktop={showDesktop}>
      <HerOnboarding client={client} onClose={onClose} onAsk={vi.fn()} />
    </HerCompletionOverlayHost>;
    const view = render(host("account-a:session-1:build", first));
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    view.rerender(host("account-b:session-2:primary", next));
    view.rerender(host("account-a:session-1:build", next));
    await act(async () => deferred.resolve(summary));
    expect(screen.queryByRole("dialog", { name: "Brain setup finished" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start using Matrix" })).toBeNull();
    expect(first).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });


  it("keeps the empty preview open when completion fails and switches only after retry is saved", async () => {
    const client = fakeClient();
    const session = await client.advance("s", 1, "suggestions");
    const completion = vi.mocked(client.complete);
    completion.mockRejectedValueOnce(new OnboardingRequestError(503, "unavailable"));
    const showDesktop = vi.fn(() => true);
    const onClose = vi.fn();
    render(<HerCompletionOverlayHost ownerSessionKey="account-a:session-1:build" showDesktop={showDesktop}>
      <HerOnboarding client={client} onClose={onClose} onAsk={vi.fn()} />
    </HerCompletionOverlayHost>);
    const continueButton = await screen.findByRole("button", { name: "Continue" });
    await waitFor(() => expect(continueButton).toBeEnabled());
    fireEvent.click(continueButton);
    const start = await screen.findByRole("button", { name: "Start using Matrix" });
    await act(async () => { fireEvent.click(start); });
    expect(completion).toHaveBeenCalledExactlyOnceWith(session.id, session.revision);
    expect(start).toBeVisible();
    expect(showDesktop).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(start); });
    expect(completion).toHaveBeenCalledTimes(2);
    expect(showDesktop).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("dismisses Done through Ask or Escape without switching views", async () => {
    const client = fakeClient();
    await client.complete("s", 1);
    const showDesktop = vi.fn(() => true);
    const onClose = vi.fn();
    const onAsk = vi.fn();
    const host = (key: string) => <HerCompletionOverlayHost ownerSessionKey={key} showDesktop={showDesktop}>
      <HerOnboarding key={key} client={client} onClose={onClose} onAsk={onAsk} />
    </HerCompletionOverlayHost>;
    const view = render(host("account-a:session-1:build"));
    fireEvent.click(await screen.findByRole("button", { name: "Ask your brain" }));
    expect(onAsk).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    view.rerender(host("account-a:session-1:primary"));
    const dialog = await screen.findByRole("dialog", { name: "Brain setup finished" });
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(showDesktop).not.toHaveBeenCalled();
  });

  it("closes normally when the captured host refuses the Desktop transition", async () => {
    const client = fakeClient();
    await client.complete("s", 1);
    const refused = vi.fn(() => false);
    const onClose = vi.fn();
    render(<HerCompletionOverlayHost ownerSessionKey="account-a:session-1:build" showDesktop={refused}>
      <HerOnboarding client={client} onClose={onClose} onAsk={vi.fn()} />
    </HerCompletionOverlayHost>);
    fireEvent.click(await screen.findByRole("button", { name: "Start using Matrix" }));
    expect(refused).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog", { name: "Brain setup finished" })).toBeNull();
  });
});

describe("Her onboarding (typed path)", () => {
  afterEach(cleanup);

  it("walks hello → life with Noted chips → suggestions → done, listing only what was accepted", async () => {
    const client = fakeClient();
    const onClose = vi.fn();
    render(<HerOnboarding client={client} onClose={onClose} onAsk={vi.fn()} />);
    expect(await screen.findByText("Hi, I'm Matrix.", {}, { timeout: 5_000 })).toBeInTheDocument();
    expect(screen.getByText("Processing on your computer")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Start" })); });
    const input = await screen.findByLabelText("Tell Matrix about your life");
    fireEvent.change(input, { target: { value: "Sam is my housemate" } });
    await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); });
    expect(await screen.findByRole("button", { name: "Remove Sam" })).toBeInTheDocument();
    expect(screen.getByText("Where do you live?")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "That's it" })); });
    expect(await screen.findByText("Here's what I learned")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "People" })).toHaveTextContent("Sam");
    const fromSources = await screen.findByRole("region", { name: "Subscriptions" });
    expect(fromSources).toHaveTextContent("Netflix");
    expect(fromSources).toHaveTextContent("€13.99 a month");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Remove Gym" })); });
    expect(client.dismissEntity).toHaveBeenCalledWith("55555555-5555-4555-8555-555555555555", 1);
    expect(screen.getByRole("region", { name: "Subscriptions" })).not.toHaveTextContent("Gym");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Looks right" })); });
    expect(client.confirmLearned).toHaveBeenCalledOnce();
    // Only what was on screen is confirmed: Netflix at its revision, not the dismissed Gym.
    expect(vi.mocked(client.confirmLearned).mock.calls[0]![2]).toEqual([{ id: "44444444-4444-4444-8444-444444444444", revision: 1 }]);
    expect(await screen.findByText("Here's what I can set up for you")).toBeInTheDocument();
    expect(screen.getByText("0 added · 0 not now")).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Accept" })[0]!); });
    expect(await screen.findByText("1 added · 0 not now")).toBeInTheDocument();
    expect(screen.getByText("Added")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Continue" })); });
    expect(await screen.findByText("You're all set")).toBeInTheDocument();
    expect(screen.getByText(/Apps: People$/)).toBeInTheDocument();
    expect(screen.queryByText(/Subscriptions/)).not.toBeInTheDocument();
    expect(client.completed).toBe(true);
  });

  it("with nothing accepted says so, keeps suggestions one click away, and never shows an empty list", async () => {
    const client = fakeClient();
    await client.advance("s", 1, "suggestions"); // resumes at the stored stage (O-8)
    render(<HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} />);
    const continueButton = await screen.findByRole("button", { name: "Continue" }, { timeout: 5_000 });
    await waitFor(() => expect(continueButton).toBeEnabled());
    await act(async () => { fireEvent.click(continueButton); });
    expect(await screen.findByText("Your Brain is ready.")).toBeInTheDocument();
    expect(screen.queryByText("Set up for you")).not.toBeInTheDocument();
    expect(client.completed).toBe(false);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "See suggestions again" })); });
    expect(await screen.findByText("Here's what I can set up for you")).toBeInTheDocument();
  });

  it("keeps Continue disabled while an app decision is awaiting persistence", async () => {
    const client = fakeClient();
    await client.advance("s", 1, "suggestions");
    const persist = vi.mocked(client.decide).getMockImplementation()!;
    let finish!: () => void;
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(client.decide).mockImplementationOnce(async (...input) => { await waiting; return persist(...input); });
    render(<HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} />);

    fireEvent.click((await screen.findAllByRole("button", { name: "Accept" }))[0]!);
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    expect(screen.getAllByRole("button", { name: "Accept" }).every(button => (button as HTMLButtonElement).disabled)).toBe(true);

    await act(async () => finish());
    expect(await screen.findByText("1 added · 0 not now")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
  });

  it("waits for a source dismissal before sending the reviewed candidate IDs", async () => {
    const client = fakeClient();
    await client.advance("s", 1, "learned");
    const dismiss = vi.mocked(client.dismissEntity).getMockImplementation()!;
    let finish!: () => void;
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(client.dismissEntity).mockImplementationOnce(async (...input) => { await waiting; return dismiss(...input); });
    render(<HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: "Remove Gym" }));
    const confirm = screen.getByRole("button", { name: "Looks right" });
    expect(confirm).toBeDisabled();
    expect(client.confirmLearned).not.toHaveBeenCalled();

    await act(async () => finish());
    expect(confirm).toBeEnabled();
    await act(async () => { fireEvent.click(confirm); });
    expect(vi.mocked(client.confirmLearned).mock.calls[0]![2]).toEqual([{ id: "44444444-4444-4444-8444-444444444444", revision: 1 }]);
  });

  it("retries a failed source-only review in place before confirming candidates", async () => {
    const client = fakeClient();
    const session = await client.advance("s", 1, "learned");
    const load = vi.mocked(client.learnedEntities);
    const candidates = await load();
    let recover!: (entities: BrainEntity[]) => void;
    load.mockClear()
      .mockRejectedValueOnce(new OnboardingRequestError(503, "unavailable"))
      .mockImplementationOnce(() => new Promise(resolve => { recover = resolve; }));
    render(<HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} />);

    const confirm = await screen.findByRole("button", { name: "Looks right" });
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("status")).toHaveTextContent("Couldn't load the items from your connected sources.");
    expect(confirm).toBeDisabled();
    fireEvent.click(retry);
    expect(screen.getByRole("heading", { name: "Here's what I learned" })).toBeVisible();
    expect(confirm).toBeDisabled();
    expect(client.confirmLearned).not.toHaveBeenCalled();

    await act(async () => { recover(candidates); });
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Subscriptions" })).toHaveTextContent("Netflix");
    expect(confirm).toBeEnabled();
    await act(async () => { fireEvent.click(confirm); });
    expect(client.confirmLearned).toHaveBeenCalledWith(session.id, session.revision, candidates.map(({ id, revision }) => ({ id, revision })));
  });

  it("keeps suggestions open and lets the owner retry Continue if the latest counts could not load", async () => {
    const client = fakeClient();
    await client.advance("s", 1, "suggestions");
    const readSuggestions = vi.spyOn(client, "suggestions");
    render(<HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} />);

    const next = await screen.findByRole("button", { name: "Continue" });
    await waitFor(() => expect(next).toBeEnabled());
    readSuggestions.mockRejectedValueOnce(new OnboardingRequestError(503, "unavailable"));
    fireEvent.click(next);

    expect(await screen.findByRole("alert")).toHaveTextContent("Brain isn't available right now.");
    expect(next).toBeEnabled();
    expect(client.completed).toBe(false);
    fireEvent.click(next);
    expect(await screen.findByText("Your Brain is ready.")).toBeInTheDocument();
  });

  it("retries the setup summary after completion without repeating the completed write", async () => {
    const client = fakeClient();
    await client.advance("s", 1, "suggestions");
    await client.decide("22222222-2222-4222-8222-222222222222", "accept", 1);
    const summary = vi.spyOn(client, "summary").mockRejectedValueOnce(new OnboardingRequestError(503, "unavailable"));
    render(<HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} />);

    const next = await screen.findByRole("button", { name: "Continue" });
    await waitFor(() => expect(next).toBeEnabled());
    await act(async () => { fireEvent.click(next); });

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your setup summary.");
    expect(client.complete).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { name: "You're all set" })).toBeVisible();
    expect(screen.getByText("Apps: People")).toBeVisible();
    expect(summary).toHaveBeenCalledTimes(2);
    expect(client.complete).toHaveBeenCalledOnce();
  });

  it("includes a registered first-rabbit step in progress between suggestions and completion", async () => {
    const client = fakeClient();
    await client.advance("s", 1, "suggestions");
    await client.decide("22222222-2222-4222-8222-222222222222", "accept", 1);
    const unregister = registerOnboardingStep({
      id: "fixture-first-rabbit", title: "First rabbit",
      component: ({ onDone }) => <button type="button" onClick={onDone}>Finish sample</button>,
    });
    try {
      render(<HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} />);
      const next = await screen.findByRole("button", { name: "Continue" });
      await waitFor(() => expect(next).toBeEnabled());
      await act(async () => { fireEvent.click(next); });

      const finish = await screen.findByRole("button", { name: "Finish sample" });
      expect(screen.getByRole("list", { name: "Step 5 of 6" })).toBeVisible();
      expect(client.complete).not.toHaveBeenCalled();
      fireEvent.click(finish);
      expect(await screen.findByRole("heading", { name: "You're all set" })).toBeVisible();
      expect(screen.getByRole("list", { name: "Step 6 of 6" })).toBeVisible();
    } finally {
      cleanup();
      unregister();
    }
  });

  it("shows the model route instead of 'on your computer' when chips come from a model", async () => {
    render(<HerOnboarding client={fakeClient({ notedBy: { kind: "model", label: "Matrix AI" } })} onClose={vi.fn()} onAsk={vi.fn()} />);
    expect(await screen.findByText("Noting with Matrix AI")).toBeInTheDocument();
    expect(screen.queryByText("Processing on your computer")).not.toBeInTheDocument();
  });

  it("adopts the server's session on a revision conflict instead of dropping it", async () => {
    const client = fakeClient();
    render(<HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} />);
    await screen.findByText("Hi, I'm Matrix.");
    await act(async () => { await client.advance("s", 1, "life"); }); // another window moved on
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Start" })); });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("changed in another window"));
    expect(screen.getByLabelText("Tell Matrix about your life")).toBeInTheDocument();
  });
});

describe("Her voice availability", () => {
  afterEach(cleanup);
  it("stays typed-only (no talk button) when the host has no talk controller, even if the brief exists", async () => {
    render(<HerOnboarding client={fakeClient({ voiceBrief: "her-onboarding" })} onClose={vi.fn()} onAsk={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Start" }, { timeout: 5_000 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start talking" })).not.toBeInTheDocument();
  });
});

describe("Her saved stages and source access", () => {
  afterEach(cleanup);

  it("shows the supplied privacy facts and returns to the same source stage", async () => {
    const client = fakeClient();
    await client.advance("s", 1, "sources");
    const loadPrivacy = vi.fn(async () => ({
      computerName: "Kitchen computer", vaultPath: "~/brain" as const, indexLocation: "owner_database" as const,
      askRoute: { label: "Owner route", maxSnippets: 3, snippetChars: 500 }, googleDataToAskRoute: false,
      onboardingSendsSourceContent: false as const, paused: false,
    }));
    render(<HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} loadPrivacy={loadPrivacy} />);

    const trigger = await screen.findByRole("button", { name: "Processing on your computer" });
    trigger.focus();
    fireEvent.click(trigger);
    const facts = screen.getByRole("region", { name: "Where your life is processed" });
    expect(within(facts).getByRole("heading", { name: "Where your life is processed" })).toHaveFocus();
    expect(await within(facts).findByText(/Kitchen computer/)).toBeInTheDocument();
    expect(within(facts).getByText(/3 short snippets \(500 characters each\) to Owner route/)).toBeInTheDocument();
    expect(within(facts).getByText(/own database/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));

    expect(await screen.findByText("Which of these can I look at?")).toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(client.advance).toHaveBeenCalledOnce();
  });

  it("resumes the saved source stage from the pause screen without advancing it", async () => {
    const client = fakeClient();
    await client.advance("s", 1, "sources");
    const onResume = vi.fn();
    const props = { client, onClose: vi.fn(), onAsk: vi.fn(), onResume };
    const { rerender } = render(<HerOnboarding {...props} sourcesPaused />);

    const paused = await screen.findByRole("region", { name: "Paused" });
    expect(screen.queryByText("Which of these can I look at?")).not.toBeInTheDocument();
    fireEvent.click(within(paused).getByRole("button", { name: "Resume" }));
    expect(onResume).toHaveBeenCalledOnce();

    rerender(<HerOnboarding {...props} sourcesPaused={false} />);
    expect(await screen.findByText("Which of these can I look at?")).toBeInTheDocument();
    expect(client.advance).toHaveBeenCalledOnce();
  });
  it("starts a first session only after the gateway confirms there is no saved session", async () => {
    const client = fakeClient();
    vi.spyOn(client, "get").mockResolvedValue(null);
    const start = vi.spyOn(client, "start");
    render(<HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} />);
    expect(await screen.findByText("Hi, I'm Matrix.")).toBeVisible();
    expect(start).toHaveBeenCalledOnce();
  });

  it("reloads the persisted completion summary without starting a new session", async () => {
    const client = fakeClient();
    const start = vi.spyOn(client, "start");
    await client.advance("s", 1, "suggestions");
    await client.decide("22222222-2222-4222-8222-222222222222", "accept", 1);
    await client.complete("s", 2);

    render(<HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: "You're all set" })).toBeInTheDocument();
    expect(screen.getByText("Apps: People")).toBeInTheDocument();
    expect(start).not.toHaveBeenCalled();
  });

  it("shows saved Brain details when no apps were added", async () => {
    const client = fakeClient();
    const start = vi.spyOn(client, "start");
    await client.advance("s", 1, "suggestions");
    await client.complete("s", 2);

    render(<HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} />);

    expect(await screen.findByText(/Brain: 3 notes, 1 person/)).toBeVisible();
    expect(screen.queryByText(/^Apps:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Nothing else was set up/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "See suggestions again" })).toBeVisible();
    expect(start).not.toHaveBeenCalled();
  });

  it("keeps the empty completion when there are no recorded outcomes", async () => {
    const client = fakeClient();
    await client.advance("s", 1, "suggestions");
    await client.complete("s", 2);
    vi.spyOn(client, "summary").mockResolvedValue({ apps: [], notes: 0, noted: 0, people: 0 });

    render(<HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} />);

    expect(await screen.findByText(/Nothing else was set up/)).toBeVisible();
    expect(screen.queryByText(/^Brain:/)).not.toBeInTheDocument();
  });

  it("retries a pending person note without confirming the reviewed candidates again", async () => {
    const client = fakeClient();
    const learned = await client.advance("s", 1, "learned");
    const suggestions = { ...learned, stage: "suggestions", revision: learned.revision + 1 };
    const person: BrainEntity = {
      id: "77777777-7777-4777-8777-777777777777",
      kind: "person", status: "candidate", revision: 3, evidence: [],
      data: { name: "Sam Reed", email: null, relation: null, sentCount: 4 },
    };
    const base = "/api/brain/onboarding";
    const failNotes = { people: 0, notesFailed: 1, notesPending: true };
    const fetch = vi.fn(async (path: string, init: { method: string; body?: string }) => {
      switch (`${init.method} ${path}`) {
        case `GET ${base}`:
        case `POST ${base}/start`:
          return Response.json({ session: learned });
        case `GET ${base}/voice`:
          return Response.json(await client.voice());
        case "GET /api/brain/entities?status=candidate&limit=500":
          return Response.json({ entities: [person], nextCursor: null });
        case `POST ${base}/learned/confirm`:
          return Response.json({ session: suggestions, ...failNotes, entities: null, unconfirmed: 0 });
        case `GET ${base}/suggestions`:
          return Response.json(await client.suggestions());
        case `POST ${base}/learned/notes`:
          return Response.json({ people: 1, notesFailed: 0, notesPending: false });
        default:
          throw new Error(`Unexpected request ${init.method} ${path}`);
      }
    });

    render(<HerOnboarding fetch={fetch} onClose={vi.fn()} onAsk={vi.fn()} />);
    const confirm = await screen.findByRole("button", { name: "Looks right" });
    expect(await screen.findByText("Sam Reed")).toBeInTheDocument();
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);

    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(await screen.findByText("Here's what I can set up for you")).toBeInTheDocument();
    fireEvent.click(retry);

    await waitFor(() => expect(retry).not.toBeInTheDocument());
    const writes = fetch.mock.calls.filter(([path, init]) => path.startsWith(`${base}/learned/`) && init.method === "POST");
    expect(writes.map(([path]) => path)).toEqual([
      `${base}/learned/confirm`, `${base}/learned/notes`,
    ]);
    expect(JSON.parse(writes[0]?.[1].body ?? "{}")).toEqual({
      sessionId: learned.id, baseRevision: learned.revision,
      reviewed: [{ id: person.id, revision: person.revision }],
    });
  });

  it("can finish choosing sources while a previously connected source is being forgotten", async () => {
    const client = fakeClient();
    const session = await client.advance("s", 1, "sources");
    const sourcesFetch = vi.fn(async () => Response.json({
      sources: [{ id: "66666666-6666-4666-8666-666666666666", kind: "gmail", status: "forgetting",
        revision: 3, scopes: null, items: 0, discovered: 0, lastSyncAt: null, error: null }],
      complete: 0, total: 0, partial: false,
    }));
    render(<HerOnboarding client={client} fetch={sourcesFetch} onClose={vi.fn()} onAsk={vi.fn()} />);
    await screen.findByText("Brain is forgetting this source.");
    fireEvent.click(screen.getByRole("button", { name: "Continue without sources" }));
    expect(await screen.findByRole("heading", { name: "Here's what I learned" })).toBeVisible();
    expect(client.advance).toHaveBeenLastCalledWith(session.id, session.revision, "learned");
    expect(sourcesFetch).toHaveBeenCalledTimes(1);
  });

  it("resumes analysis with the gateway's partial progress and lets the owner review what was found", async () => {
    const client = fakeClient();
    const analysing = await client.advance("s", 1, "analysing");
    const base = "/api/brain/onboarding";
    const progress = {
      complete: 1, total: 2, partial: true,
      sources: [
        { id: "66666666-6666-4666-8666-666666666666", kind: "gmail", status: "slow", revision: 3,
          scopes: { kind: "gmail", headers: true, receiptBodies: false, frequentContactBodies: false },
          items: 12, discovered: 4, lastSyncAt: null, error: null },
        { id: "77777777-7777-4777-8777-777777777777", kind: "calendar", status: "complete", revision: 4,
          scopes: { kind: "calendar", events: true }, items: 8, discovered: 2, lastSyncAt: at, error: null },
      ],
    };
    const fetch = vi.fn(async (path: string, init: { method: string; body?: string }) => {
      switch (`${init.method} ${path}`) {
        case `GET ${base}`:
        case `POST ${base}/start`:
          return Response.json({ session: analysing, progress });
        case `GET ${base}/voice`:
          return Response.json(await client.voice());
        case `POST ${base}/stage`:
          expect(JSON.parse(init.body ?? "null")).toEqual({ sessionId: analysing.id, baseRevision: analysing.revision, stage: "learned" });
          return Response.json({ session: await client.advance(analysing.id, analysing.revision, "learned") });
        case "GET /api/brain/entities?status=candidate&limit=500":
          return Response.json({ entities: [], nextCursor: null });
        default:
          throw new Error(`Unexpected request ${init.method} ${path}`);
      }
    });

    render(<HerOnboarding fetch={fetch} onClose={vi.fn()} onAsk={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: /Getting to know your life/ })).toBeInTheDocument();
    expect(await screen.findByText(/1 of 2 done/)).toBeInTheDocument();
    expect(screen.getByRole("listitem", { name: "Gmail" })).toHaveTextContent("Slow");
    expect(screen.getByRole("listitem", { name: "Calendar" })).toHaveTextContent("Done");
    fireEvent.click(screen.getByRole("button", { name: "Review what I learned" }));
    expect(await screen.findByRole("heading", { name: "Here's what I learned" })).toBeInTheDocument();
  });
});

describe("Meet your brain entry points", () => {
  afterEach(cleanup);
  it("shows the CTA on an empty vault only when onboarding is available", async () => {
    const { EmptyVault } = await import("../../../packages/ui/src/brain/EmptyVault");
    const { rerender } = render(<EmptyVault busy={false} onStartWriting={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /Meet your brain/ })).not.toBeInTheDocument();
    const onMeet = vi.fn();
    rerender(<EmptyVault busy={false} onStartWriting={vi.fn()} onMeet={onMeet} />);
    fireEvent.click(screen.getByRole("button", { name: /Meet your brain/ }));
    expect(onMeet).toHaveBeenCalledOnce();
  });
});

describe("Hatch hand-off to WS-6", () => {
  afterEach(cleanup);
  it("offers 'Hatch your first rabbit' only while WS-6's rabbits.new command is registered", async () => {
    const { DoneView } = await import("../../../packages/ui/src/brain-onboarding/DoneView");
    const { studioCommands } = await import("../../../packages/ui/src/studio/registry/registries.js");
    const summary = { apps: [{ app: "brain-people" as const, title: "People", path: "apps/brain-people/index.html" }], notes: 3, noted: 2, people: 1 };
    const onClose = vi.fn();
    const { rerender } = render(<DoneView summary={summary} onClose={onClose} onAsk={vi.fn()} onSeeSuggestions={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Hatch your first rabbit" })).not.toBeInTheDocument();
    const run = vi.fn();
    const remove = studioCommands.register({ id: "rabbits.new", title: "New rabbit", group: "Rabbits", run });
    rerender(<DoneView summary={summary} onClose={onClose} onAsk={vi.fn()} onSeeSuggestions={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Hatch your first rabbit" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledOnce();
    remove();
  });
});

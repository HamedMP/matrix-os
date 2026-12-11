// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BrainEntity, BrainOnboardingState, BrainSuggestion } from "@matrix-os/contracts/brain";
import { HerOnboarding } from "../../../packages/ui/src/brain-onboarding/HerOnboarding";
import { OnboardingRequestError, type OnboardingClient } from "../../../packages/ui/src/brain-onboarding/onboarding-client";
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


  it("opens visible Brain Ask across the view switch after the original Brain has unmounted", async () => {
    const client = fakeClient();
    await client.complete("s", 1);
    const oldStore = vi.fn();
    const fromCurrentProps = vi.fn(() => false);
    const showDesktop = vi.fn(() => true);
    const opened = vi.fn();
    function Host({ leftStudio }: { leftStudio: boolean }) {
      const [showAsk, setShowAsk] = React.useState(false);
      const showBrainAsk = () => { opened(); setShowAsk(true); return true; };
      return <HerCompletionOverlayHost ownerSessionKey="account-a:session-1:build" showDesktop={showDesktop}
        showBrainAsk={leftStudio ? fromCurrentProps : showBrainAsk}>
        {showAsk ? <main><h1>Ask your brain</h1></main> : leftStudio ? <main>Desktop view</main> : <main>
          <span>Brain origin</span><HerOnboarding client={client} onClose={vi.fn()} onAsk={oldStore} />
        </main>}
      </HerCompletionOverlayHost>;
    }
    const view = render(<Host leftStudio={false} />);
    const overlay = await screen.findByRole("dialog", { name: "Brain setup finished" });
    view.rerender(<Host leftStudio />);
    expect(screen.queryByText("Brain origin")).toBeNull();
    expect(screen.getByText("Desktop view")).toBeInTheDocument();
    fireEvent.click(within(overlay).getByRole("button", { name: "Ask your brain" }));
    expect(await screen.findByRole("heading", { name: "Ask your brain" })).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Brain setup finished" })).toBeNull();
    expect(opened).toHaveBeenCalledOnce();
    expect(fromCurrentProps).not.toHaveBeenCalled();
    expect(showDesktop).not.toHaveBeenCalled();
    expect(oldStore).not.toHaveBeenCalled();
  });


  it("refuses an old overlay action as soon as the authenticated owner changes", async () => {
    const client = fakeClient();
    await client.complete("s", 1);
    let ownerCurrent = true;
    const showBrainAsk = vi.fn(() => false);
    const showDesktop = vi.fn(() => true);
    const onClose = vi.fn();
    const onAsk = vi.fn();
    render(<HerCompletionOverlayHost ownerSessionKey="account-a:session-1:build" isOwnerCurrent={() => ownerCurrent}
      showBrainAsk={showBrainAsk} showDesktop={showDesktop}>
      <HerOnboarding client={client} onClose={onClose} onAsk={onAsk} />
    </HerCompletionOverlayHost>);
    const overlay = await screen.findByRole("dialog", { name: "Brain setup finished" });
    // The host's synchronous authority changed before React rendered its new key.
    ownerCurrent = false;
    fireEvent.click(within(overlay).getByRole("button", { name: "Ask your brain" }));
    expect(showBrainAsk).not.toHaveBeenCalled();
    expect(showDesktop).not.toHaveBeenCalled();
    expect(onAsk).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Brain setup finished" })).toBeNull();
  });


  it("only opens the Rabbit command from a still-current completion card", async () => {
    const { studioCommands } = await import("../../../packages/ui/src/studio/registry/registries.js");
    const client = fakeClient();
    await client.complete("s", 1);
    let ownerCurrent = true;
    const run = vi.fn();
    const close = vi.fn();
    const remove = studioCommands.register({ id: "rabbits.new", title: "New rabbit", group: "Rabbits", run });
    const completion = (key: string) => <HerCompletionOverlayHost ownerSessionKey={key} isOwnerCurrent={() => ownerCurrent}>
      <HerOnboarding key={key} client={client} onClose={close} onAsk={vi.fn()} />
    </HerCompletionOverlayHost>;
    try {
      const view = render(completion("account-a:session-1:build"));
      const stale = await screen.findByRole("button", { name: "Hatch your first rabbit" });
      ownerCurrent = false;
      fireEvent.click(stale);
      expect(run).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();

      ownerCurrent = true;
      view.rerender(completion("account-a:session-2:build"));
      fireEvent.click(await screen.findByRole("button", { name: "Hatch your first rabbit" }));
      expect(run).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledOnce();
    } finally {
      remove();
    }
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


  it("retries a saved notes-only summary without repeating completion", async () => {
    const client = fakeClient();
    await client.complete("s", 1);
    const summary = { apps: [], notes: 2, noted: 1, people: 1 };
    vi.spyOn(client, "summary").mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue(summary);
    const showDesktop = vi.fn(() => true);
    render(<HerCompletionOverlayHost ownerSessionKey="account-a:session-1:build" showDesktop={showDesktop}>
      <HerOnboarding client={client} onClose={vi.fn()} onAsk={vi.fn()} />
    </HerCompletionOverlayHost>);
    expect(await screen.findByText("Couldn't load your setup summary.")).toBeVisible();
    expect(showDesktop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Brain: 2 notes, 1 person, 1 thing noted")).toBeVisible();
    expect(client.complete).toHaveBeenCalledOnce();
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

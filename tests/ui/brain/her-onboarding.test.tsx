// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrainEntity, BrainOnboardingState, BrainSuggestion } from "@matrix-os/contracts/brain";
import { HerOnboarding } from "../../../packages/ui/src/brain-onboarding/HerOnboarding";
import { OnboardingRequestError, type OnboardingClient } from "../../../packages/ui/src/brain-onboarding/onboarding-client";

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

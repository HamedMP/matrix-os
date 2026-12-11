// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HatchDraftSchema, type HatchDraft, type HatchDraftPayload } from "../../../packages/contracts/src/rabbits/index.js";
import { HatchFlow } from "../../../packages/ui/src/rabbits/hatch/HatchFlow.js";
import { EGG_DURATION_MS } from "../../../packages/ui/src/rabbits/hatch/EggAnimation.js";
import { RabbitsClientError, type RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { HATCH_AUTOSAVE_MS } from "../../../packages/ui/src/rabbits/use-hatch-draft.js";

/** An in-memory draft server that validates with the real contracts. */
function draftServer(options: { existing?: boolean; hatchRequestId?: string } = {}) {
  const at = new Date().toISOString();
  let draft: HatchDraft = HatchDraftSchema.parse({ draftId: "hdr_0123456789abcdef", step: "purpose", source: "blank", payload: {}, revision: 1,
    createdAt: at, updatedAt: at, expiresAt: at, hatchedRabbitId: null, ...(options.hatchRequestId ? { hatchRequestId: options.hatchRequestId } : {}) });
  const updates: Array<{ baseRevision: number; payload?: HatchDraftPayload; step?: string }> = [];
  let live = options.existing ?? false;
  const client = {
    drafts: {
      list: vi.fn(async () => live ? [draft] : []),
      discard: vi.fn(async () => { live = false; }),
      get: vi.fn(async () => draft),
      create: vi.fn(async () => { live = true; return draft; }),
      update: vi.fn(async (_id: string, input: { baseRevision: number; payload?: HatchDraftPayload; step?: HatchDraft["step"] }) => {
        updates.push(input);
        // Like the gateway: a claimed draft (an interrupted hatch) refuses edits.
        if (input.baseRevision !== draft.revision || draft.hatchRequestId) throw new RabbitsClientError("conflict");
        draft = HatchDraftSchema.parse({ ...draft, revision: draft.revision + 1, step: input.step ?? draft.step, payload: { ...draft.payload, ...input.payload } });
        return draft;
      }),
      hatch: vi.fn(async () => ({ rabbitId: "bot_0123456789abcdef", draftId: draft.draftId, operation: "created" as const })),
    },
  } as unknown as RabbitsClient & { drafts: { hatch: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn>; discard: ReturnType<typeof vi.fn> } };
  // Another window saving the same draft.
  const otherWindow = (payload: HatchDraftPayload) => {
    draft = HatchDraftSchema.parse({ ...draft, revision: draft.revision + 1, payload: { ...draft.payload, ...payload } });
  };
  return { client, updates, current: () => draft, otherWindow };
}

let reducedMotion = false;
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  reducedMotion = false;
  window.matchMedia = ((query: string) => ({ matches: reducedMotion && query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} })) as never;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

async function open(server = draftServer(), onHatched = vi.fn()) {
  render(<HatchFlow client={server.client} onHatched={onHatched} onCancel={() => undefined} />);
  await screen.findByRole("button", { name: "Next" });
  await act(async () => { await Promise.resolve(); });
  return { server, onHatched };
}

describe("HatchFlow (R.3–R.5c)", () => {
  it("opens the pinned draft by ID and saves against the returned revision", async () => {
    const server = draftServer();
    server.otherWindow({ purpose: "Imported purpose" });
    const { draftId, revision } = server.current();
    render(<HatchFlow client={server.client} draftId={draftId} onCancel={vi.fn()} onHatched={vi.fn()} />);
    const purpose = await screen.findByDisplayValue("Imported purpose");
    expect(server.client.drafts.get).toHaveBeenCalledWith(draftId, expect.any(AbortSignal));
    expect(server.client.drafts.list).not.toHaveBeenCalled();
    expect(server.client.drafts.create).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Start over" })).toBeNull();
    fireEvent.change(purpose, { target: { value: "Review imported purpose" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(HATCH_AUTOSAVE_MS + 10); });
    expect(server.client.drafts.update).toHaveBeenCalledWith(draftId, {
      baseRevision: revision, payload: { purpose: "Review imported purpose" },
    });
  });

  it("keeps a pinned Hatch unavailable after a mismatched reply and retries only its ID", async () => {
    const server = draftServer();
    const draftId = "hdr_fedcba9876543210";
    render(<HatchFlow client={server.client} draftId={draftId} onCancel={vi.fn()} onHatched={vi.fn()} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => { await Promise.resolve(); });
    expect(server.client.drafts.get).toHaveBeenCalledTimes(2);
    expect(server.client.drafts.get).toHaveBeenLastCalledWith(draftId, expect.any(AbortSignal));
    expect(server.client.drafts.create).not.toHaveBeenCalled();
    expect(server.client.drafts.list).not.toHaveBeenCalled();
    expect(server.client.drafts.update).not.toHaveBeenCalled();
  });

  it("does not adopt a different draft returned by a pinned autosave", async () => {
    const server = draftServer();
    const { draftId } = server.current();
    server.client.drafts.update.mockResolvedValueOnce({ ...server.current(), draftId: "hdr_fedcba9876543210" });
    render(<HatchFlow client={server.client} draftId={draftId} onCancel={vi.fn()} onHatched={vi.fn()} />);
    const purpose = await screen.findByLabelText("What is your rabbit for?");
    await act(async () => { await Promise.resolve(); });
    fireEvent.change(purpose, { target: { value: "Only this draft" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(HATCH_AUTOSAVE_MS + 10); });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect((purpose as HTMLTextAreaElement).disabled || purpose.closest("fieldset")?.disabled).toBe(true);
    expect(server.client.drafts.update.mock.calls.map(([id]) => id)).toEqual([draftId]);
  });

  it("closes the pinned view on a binding change before it can adopt a delayed old reply", async () => {
    const original = draftServer();
    const replacement = draftServer();
    const { draftId } = original.current();
    const lateRead = Promise.withResolvers<HatchDraft>();
    vi.mocked(original.client.drafts.get).mockReturnValue(lateRead.promise);
    const view = render(<HatchFlow client={original.client} draftId={draftId} onCancel={vi.fn()} onHatched={vi.fn()} />);
    await act(async () => { await Promise.resolve(); });
    const signal = vi.mocked(original.client.drafts.get).mock.calls[0]?.[1];
    expect(signal?.aborted).toBe(false);
    view.rerender(<HatchFlow client={replacement.client} draftId={draftId} onCancel={vi.fn()} onHatched={vi.fn()} />);
    await act(async () => { lateRead.resolve(original.current()); });
    expect(signal?.aborted).toBe(true);
    expect(screen.getByText("Open this draft on the computer where it was loaded.")).toBeTruthy();
    expect(replacement.client.drafts.get).not.toHaveBeenCalled();
    expect(replacement.client.drafts.create).not.toHaveBeenCalled();
    expect(replacement.client.drafts.update).not.toHaveBeenCalled();
  });

  it("updates the preview in the same render and keeps input across Back and Next", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "Keep CI green" } });
    expect(screen.getByLabelText("Preview").textContent).toContain("Keep CI green");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("heading", { name: "Personality" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect((screen.getByLabelText("What is your rabbit for?") as HTMLTextAreaElement).value).toBe("Keep CI green");
  });

  it("picks up an unfinished draft instead of starting another, and Start over discards it", async () => {
    const server = draftServer({ existing: true });
    render(<HatchFlow client={server.client} onCancel={() => undefined} onHatched={() => undefined} />);
    expect(await screen.findByText(/Picked up your unfinished rabbit/)).toBeTruthy();
    expect(server.client.drafts.create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(server.client.drafts.discard).toHaveBeenCalledWith("hdr_0123456789abcdef", 1);
    expect(server.client.drafts.create).toHaveBeenCalledOnce();
  });

  it("keeps saving when another window saved the same draft, with this window's edits on top", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { server } = await open();
    server.otherWindow({ name: "Scout" });
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "Watch the deploys" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(HATCH_AUTOSAVE_MS + 10); });
    expect(server.current().payload).toMatchObject({ name: "Scout", purpose: "Watch the deploys" });
    expect(screen.getByText(/changed in another window/)).toBeTruthy();
  });

  it("preserves an email saved in another window when retrying a concurrent Slack edit", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { server } = await open();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Environment/ })); });
    server.otherWindow({ workIdentity: { email: "work@example.com" } });
    fireEvent.change(screen.getByLabelText("Slack"), { target: { value: "@pixel" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(HATCH_AUTOSAVE_MS + 10); });
    expect(server.current().payload.workIdentity).toEqual({ email: "work@example.com", slack: "@pixel" });
  });

  it("keeps a concurrent explicit clear local until the owner resolves the conflict", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const server = draftServer({ existing: true });
    server.otherWindow({ workIdentity: { email: "original@example.com" } });
    await open(server);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Environment/ })); });
    server.otherWindow({ workIdentity: { email: "changed@example.com", slack: "@coworker" } });
    fireEvent.change(screen.getByLabelText("Work email"), { target: { value: "" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(HATCH_AUTOSAVE_MS + 10); });
    expect(server.current().payload.workIdentity).toEqual({ email: "changed@example.com", slack: "@coworker" });
    expect(screen.getByLabelText("Work email")).toHaveProperty("value", "");
    fireEvent.click(screen.getByRole("button", { name: "Use mine" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(HATCH_AUTOSAVE_MS + 10); });
    expect(server.current().payload.workIdentity).toEqual({ slack: "@coworker" });
  });

  it("lets a cleared name fall back to an automatic one instead of blocking saves", async () => {
    const { server } = await open();
    const name = screen.getByLabelText("Name");
    fireEvent.change(name, { target: { value: "Pixel" } });
    fireEvent.change(name, { target: { value: "" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(HATCH_AUTOSAVE_MS + 10); });
    expect(server.current().payload.name).toBeNull();
  });

  it("offers Try again after a failed start and never discards a draft (Codex P0)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const server = draftServer();
    server.client.drafts.create.mockRejectedValueOnce(new RabbitsClientError("network"));
    render(<HatchFlow client={server.client} onHatched={vi.fn()} onCancel={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await screen.findByRole("button", { name: "Next" });
    expect(server.client.drafts.discard).not.toHaveBeenCalled();
    const ids = server.client.drafts.create.mock.calls.map(([input]) => (input as { clientRequestId: string }).clientRequestId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it("locks an interrupted hatch after a reload and finishes it with its stored revision and request (Codex P1)", async () => {
    const server = draftServer({ existing: true, hatchRequestId: "req_original_hatch" });
    render(<HatchFlow client={server.client} onHatched={vi.fn()} onCancel={() => undefined} />);
    const finish = await screen.findByRole("button", { name: "Finish hatching" });
    expect((screen.getByLabelText("What is your rabbit for?") as HTMLTextAreaElement).closest("fieldset")!.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { fireEvent.click(finish); await vi.runOnlyPendingTimersAsync(); });
    expect(server.client.drafts.hatch).toHaveBeenCalledWith("hdr_0123456789abcdef", { baseRevision: 1, clientRequestId: "req_original_hatch" });
    expect(server.updates).toEqual([]);
  });

  it("keeps Advanced collapsed by default", async () => {
    await open();
    expect(screen.getByText("Advanced").closest("details")?.hasAttribute("open")).toBe(false);
    expect(screen.queryByLabelText("Compiled instructions")).toBeNull();
  });

  it("autosaves once after the debounce against the draft revision", async () => {
    const { server } = await open();
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "K" } });
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "Keep" } });
    expect(server.client.drafts.update).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(HATCH_AUTOSAVE_MS + 10); });
    expect(server.updates).toEqual([{ baseRevision: 1, payload: { purpose: "Keep" } }]);
  });

  it("saves optional Work fields in the draft and hatches that revision", async () => {
    const { server } = await open();
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "Keep CI green" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Environment/ })); });
    const role = screen.getByLabelText("Role") as HTMLInputElement;
    expect(role.maxLength).toBe(60);
    fireEvent.change(role, { target: { value: "Release " } });
    expect(role.value).toBe("Release ");
    fireEvent.change(role, { target: { value: "Release lead" } });
    fireEvent.change(screen.getByLabelText("Work email"), { target: { value: "pixel@example.com" } });
    fireEvent.change(screen.getByLabelText("Slack"), { target: { value: "@pixel" } });
    expect(screen.queryByRole("switch", { name: "Give it its own computer" })).toBeNull();
    const work = { role: "Release lead", workIdentity: { email: "pixel@example.com", slack: "@pixel" } };
    await act(async () => { await vi.advanceTimersByTimeAsync(HATCH_AUTOSAVE_MS + 10); });
    expect(server.current().payload).toMatchObject(work);
    cleanup();
    await open(server);
    expect((screen.getByLabelText("Role") as HTMLInputElement).value).toBe(work.role);
    expect((screen.getByLabelText("Work email") as HTMLInputElement).value).toBe(work.workIdentity.email);
    expect((screen.getByLabelText("Slack") as HTMLInputElement).value).toBe(work.workIdentity.slack);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hatch" })); });
    expect(server.client.drafts.hatch).toHaveBeenCalledWith(server.current().draftId, {
      baseRevision: server.current().revision, clientRequestId: expect.any(String), confirmSettings: true,
    });
    expect(server.current().payload).toMatchObject(work);
  });

  it("shows invalid Work identities inline and keeps them out of draft saves and Hatch", async () => {
    const { server } = await open();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Environment/ })); });
    const email = screen.getByLabelText("Work email");
    const slack = screen.getByLabelText("Slack");
    fireEvent.change(email, { target: { value: "pixel" } });
    fireEvent.change(slack, { target: { value: "pixel" } });
    expect(email.getAttribute("aria-invalid")).toBe("true");
    expect(slack.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Enter a valid email address.")).toBeTruthy();
    expect(screen.getByText("Enter a Slack @handle or member ID.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "Release lead" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(HATCH_AUTOSAVE_MS + 10); });
    expect(server.current().payload.role).toBe("Release lead");
    expect(server.updates.every(({ payload }) => payload?.workIdentity === undefined)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.keyDown(slack, { key: "Enter", metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: /^5\s*Hatch$/ }));
    expect(screen.queryByRole("heading", { name: "Ready to hatch" })).toBeNull();
    expect(server.client.drafts.hatch).not.toHaveBeenCalled();
    fireEvent.change(email, { target: { value: "pixel@example.com" } });
    fireEvent.change(slack, { target: { value: "W123ABC" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Next" })); });
    expect(screen.getByRole("heading", { name: "Ready to hatch" })).toBeTruthy();
  });

  it("moves forward with Cmd+Enter and back with Cmd+[", async () => {
    await open();
    const root = screen.getByLabelText("What is your rabbit for?");
    fireEvent.keyDown(root, { key: "Enter", metaKey: true });
    expect(screen.getByRole("heading", { name: "Personality" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("slider", { name: "Careful to Bold" }), { key: "[", metaKey: true });
    expect(screen.getByLabelText("What is your rabbit for?")).toBeTruthy();
  });

  it("locks steps and edits while the hatch commit runs", async () => {
    const { server } = await open();
    let finish: () => void = () => undefined;
    server.client.drafts.hatch.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ rabbitId: "bot_0123456789abcdef", draftId: "hdr_0123456789abcdef", operation: "created" });
    }));
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "Keep CI green" } });
    for (let step = 0; step < 4; step += 1) fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hatch" })); await vi.runOnlyPendingTimersAsync(); });
    expect((screen.getByRole("button", { name: "Back" }) as HTMLButtonElement).disabled).toBe(true);
    const saves = server.updates.length;
    fireEvent.click(screen.getByRole("button", { name: /Purpose/ }));
    await act(async () => { await vi.advanceTimersByTimeAsync(HATCH_AUTOSAVE_MS * 2); });
    expect(server.updates.length).toBe(saves);
    await act(async () => { finish(); });
  });

  it("saves typed input when Hatch closes inside the autosave debounce", async () => {
    const server = draftServer();
    const { unmount } = render(<HatchFlow client={server.client} onHatched={vi.fn()} onCancel={() => undefined} />);
    await screen.findByRole("button", { name: "Next" });
    await act(async () => { await Promise.resolve(); });
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "Watch the deploys" } });
    unmount();
    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(server.current().payload.purpose).toBe("Watch the deploys");
  });

  it("keeps pending input when Hatch reopens before a close-time save fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const server = draftServer({ existing: true });
    let fail: (error: Error) => void = () => undefined;
    server.client.drafts.update.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    const first = render(<HatchFlow client={server.client} onHatched={vi.fn()} onCancel={() => undefined} />);
    await screen.findByText(/Picked up your unfinished rabbit/);
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "Watch the deploys" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(HATCH_AUTOSAVE_MS + 10); });
    expect(server.client.drafts.update).toHaveBeenCalledTimes(1);
    first.unmount();
    render(<HatchFlow client={server.client} onHatched={vi.fn()} onCancel={() => undefined} />);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { fail(new RabbitsClientError("network")); await vi.runOnlyPendingTimersAsync(); });
    expect(server.current().payload.purpose).toBeUndefined();
    await screen.findByText(/Picked up your unfinished rabbit/);
    expect((screen.getByLabelText("What is your rabbit for?") as HTMLTextAreaElement).value).toBe("Watch the deploys");
    await act(async () => { await vi.advanceTimersByTimeAsync(HATCH_AUTOSAVE_MS + 10); });
    expect(server.current().payload.purpose).toBe("Watch the deploys");
  });

  it("hatches the look the preview showed when none was chosen", async () => {
    const { server } = await open();
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "Keep CI green" } });
    for (let step = 0; step < 4; step += 1) fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hatch" })); await vi.runOnlyPendingTimersAsync(); });
    expect(server.current().payload.look).toBeTruthy();
  });

  it("makes the owner review a changed autonomy setting before confirming Hatch", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { server } = await open();
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "Keep CI green" } });
    for (let step = 0; step < 4; step += 1) fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(async () => { await Promise.resolve(); });
    const review = within(screen.getByRole("region", { name: "Ready to hatch" }));
    expect(review.getByText("Ask before risky steps")).toBeTruthy();
    server.otherWindow({ autonomy: "full" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hatch" })); });
    expect(server.client.drafts.hatch).not.toHaveBeenCalled();
    expect(review.getByText("Full autonomy")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Review them before hatching");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hatch" })); });
    expect(server.client.drafts.hatch).toHaveBeenCalledWith(server.current().draftId,
      expect.objectContaining({ baseRevision: server.current().revision, confirmSettings: true }));
  });

  it("shows the settings another window saved when Hatch itself conflicts, and confirms only those (Codex r5 P1-2)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { server } = await open();
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "Keep CI green" } });
    for (let step = 0; step < 4; step += 1) fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(async () => { await Promise.resolve(); });
    const review = within(screen.getByRole("region", { name: "Ready to hatch" }));
    // The other window saves after this window's last save but before its hatch request lands.
    server.client.drafts.hatch.mockImplementationOnce(async () => { server.otherWindow({ autonomy: "full" }); throw new RabbitsClientError("conflict"); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hatch" })); });
    await act(async () => { await Promise.resolve(); });
    expect(review.getByText("Full autonomy")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hatch" })); });
    expect(server.client.drafts.hatch).toHaveBeenCalledTimes(2);
    expect(server.client.drafts.hatch).toHaveBeenLastCalledWith(server.current().draftId,
      expect.objectContaining({ baseRevision: server.current().revision, confirmSettings: true }));
    expect(server.current().payload.autonomy).toBe("full");
  });

  it("closes the pinned editor when Hatch conflicts with a completed draft", async () => {
    const server = draftServer();
    const { draftId } = server.current();
    render(<HatchFlow client={server.client} draftId={draftId} onCancel={vi.fn()} onHatched={vi.fn()} />);
    const purpose = await screen.findByLabelText("What is your rabbit for?");
    fireEvent.change(purpose, { target: { value: "Keep CI green" } });
    for (let step = 0; step < 4; step += 1) fireEvent.click(screen.getByRole("button", { name: "Next" }));
    server.client.drafts.hatch.mockImplementationOnce(async () => {
      vi.mocked(server.client.drafts.get).mockResolvedValueOnce(HatchDraftSchema.parse({ ...server.current(),
        hatchedRabbitId: "bot_0123456789abcdef", hatchRequestId: "req_hatch_other_window" }));
      throw new RabbitsClientError("conflict");
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hatch" })); });
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Finish hatching" })).toBeNull();
    expect(server.client.drafts.create).not.toHaveBeenCalled();
  });

  it("uses the pinned draft's completed receipt after a lost response from its own Hatch", async () => {
    reducedMotion = true;
    const server = draftServer();
    const { draftId } = server.current();
    const onHatched = vi.fn();
    render(<HatchFlow client={server.client} draftId={draftId} onCancel={vi.fn()} onHatched={onHatched} />);
    const purpose = await screen.findByLabelText("What is your rabbit for?");
    fireEvent.change(purpose, { target: { value: "Keep CI green" } });
    for (let step = 0; step < 4; step += 1) fireEvent.click(screen.getByRole("button", { name: "Next" }));
    server.client.drafts.hatch.mockImplementationOnce(async (_id: string, input: { clientRequestId: string }) => {
      vi.mocked(server.client.drafts.get).mockResolvedValueOnce(HatchDraftSchema.parse({ ...server.current(),
        hatchedRabbitId: "bot_0123456789abcdef", hatchRequestId: input.clientRequestId }));
      throw new RabbitsClientError("unavailable");
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hatch" })); });
    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(onHatched).toHaveBeenCalledWith({ rabbitId: "bot_0123456789abcdef", draftId, operation: "replayed" });
    expect(server.client.drafts.hatch).toHaveBeenCalledOnce();
  });

  it("wobbles the egg while a slow Hatch is in flight, then lands it when the rabbit exists (Codex r5 P2, FR-11)", async () => {
    const { server, onHatched } = await open();
    let land!: () => void;
    server.client.drafts.hatch.mockImplementationOnce(() => new Promise((resolve) => {
      land = () => resolve({ rabbitId: "bot_0123456789abcdef", draftId: server.current().draftId, operation: "created" as const });
    }));
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "Keep CI green" } });
    for (let step = 0; step < 4; step += 1) fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hatch" })); await Promise.resolve(); });
    expect(screen.getByRole("status", { name: "Hatching your rabbit" })).toBeTruthy();
    act(() => { vi.advanceTimersByTime(EGG_DURATION_MS + 10); });
    expect(onHatched).not.toHaveBeenCalled();
    await act(async () => { land(); await Promise.resolve(); });
    expect(screen.getByRole("button", { name: /Hatching\. Click to skip\./ })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onHatched).toHaveBeenCalledTimes(1);
  });

  it("hatches, plays the egg, and Esc skips it", async () => {
    const { server, onHatched } = await open();
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "Keep CI green" } });
    for (let step = 0; step < 4; step += 1) fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hatch" })); });
    expect(server.client.drafts.hatch).toHaveBeenCalledTimes(1);
    expect(server.current().payload.purpose).toBe("Keep CI green");
    expect(screen.getByRole("button", { name: /Hatching\. Click to skip\./ })).toBeTruthy();
    expect(onHatched).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onHatched).toHaveBeenCalledWith({ rabbitId: "bot_0123456789abcdef", draftId: "hdr_0123456789abcdef", operation: "created" });
  });

  it("skips the egg entirely under reduced motion", async () => {
    reducedMotion = true;
    const { onHatched } = await open();
    fireEvent.change(screen.getByLabelText("What is your rabbit for?"), { target: { value: "Keep CI green" } });
    for (let step = 0; step < 4; step += 1) fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Hatch" })); });
    expect(screen.queryByRole("button", { name: /Hatching\. Click to skip\./ })).toBeNull();
    expect(onHatched).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(EGG_DURATION_MS + 10); });
    expect(onHatched).toHaveBeenCalledTimes(1);
  });
});

// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrainSource, BrainSourcesProgress } from "@matrix-os/contracts/brain";
import { SourcesPanel } from "../../../packages/ui/src/brain/sources/SourcesPanel";
import type { BrainSourcesClient } from "../../../packages/ui/src/brain/sources/sources-client";

const gmail = (patch: Partial<BrainSource> = {}): BrainSource => ({
  id: "11111111-1111-4111-8111-111111111111", kind: "gmail", status: "complete", revision: 3,
  scopes: { kind: "gmail", headers: true, receiptBodies: true, frequentContactBodies: false },
  items: 1200, discovered: 14, lastSyncAt: "2026-12-08T09:00:00.000Z", error: null, ...patch,
});
const calendar = (patch: Partial<BrainSource> = {}): BrainSource => ({
  id: null, kind: "calendar", status: "not_connected", revision: null, scopes: null, items: 0, discovered: 0, lastSyncAt: null, error: null, ...patch,
});

function fakeClient(sources: BrainSource[]): BrainSourcesClient & { calls: string[] } {
  let state = sources;
  const progress = (): BrainSourcesProgress => ({ sources: state, complete: state.filter((s) => s.status === "complete").length, total: state.length, partial: false });
  const client: BrainSourcesClient & { calls: string[] } = {
    calls: [],
    list: vi.fn(async () => progress()),
    connect: vi.fn(async (kind) => { client.calls.push(`connect:${kind}`); state = state.map((s) => (s.kind === kind ? { ...s, status: "queued", id: "22222222-2222-4222-8222-222222222222", revision: 1, scopes: { kind: "calendar", events: true } } : s)); return state.find((s) => s.kind === kind)!; }),
    updateConsent: vi.fn(async (ref, baseRevision, scopes) => { client.calls.push(`consent:${ref}:${baseRevision}:${JSON.stringify(scopes)}`); state = state.map((s) => (s.id === ref ? { ...s, scopes, revision: baseRevision + 1 } : s)); return state.find((s) => s.id === ref)!; }),
    forgetPreview: vi.fn(async () => ({ revision: 3, nothingLearned: false, counts: { items: 1200, people: 9, subscriptions: 4, dates: 2, appRows: 6, reminders: 0, accessGrant: 1 as const } })),
    forget: vi.fn(async (ref, baseRevision) => { client.calls.push(`forget:${ref}:${baseRevision}`); return { revision: baseRevision + 1, undoUntil: new Date(Date.now() + 5_000).toISOString() }; }),
    undoForget: vi.fn(async (ref, baseRevision) => { client.calls.push(`undo:${ref}:${baseRevision}`); return gmail({ revision: baseRevision + 1 }); }),
  };
  return client;
}

describe("Brain sources in Settings (C3/C10/C11)", () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute("open"); };
  });
  afterEach(cleanup);

  it("explains incomplete Forget and checks whether the worker finished without submitting it again", async () => {
    const client = fakeClient([gmail({ status: "forgetting", error: "move_pending" }), calendar()]);
    render(<SourcesPanel client={client} />);
    const row = await screen.findByRole("listitem", { name: "Gmail" });
    expect(row).toHaveTextContent(/Forget is incomplete.*moved note/i);
    expect(screen.queryByRole("button", { name: "Forget Gmail" })).toBeNull();
    vi.mocked(client.list).mockResolvedValueOnce({ sources: [gmail({ id: null, status: "not_connected", scopes: null, items: 0, discovered: 0 }), calendar()],
      complete: 0, total: 0, partial: false });
    fireEvent.click(screen.getByRole("button", { name: "Check Gmail status" }));
    expect(await screen.findByRole("button", { name: "Connect Gmail" })).toBeEnabled();
    expect(client.forget).not.toHaveBeenCalled();
  });

  it("lists Gmail and Calendar with status, and connects a source", async () => {
    const client = fakeClient([gmail(), calendar()]);
    render(<SourcesPanel client={client} />);
    expect(await screen.findByRole("listitem", { name: "Gmail" })).toHaveTextContent("1,200 read · 14 found");
    const cal = screen.getByRole("listitem", { name: "Calendar" });
    expect(cal).toHaveTextContent("Not connected");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Connect Calendar" })); });
    expect(client.calls).toContain("connect:calendar");
    expect(await screen.findByRole("listitem", { name: "Calendar" })).toHaveTextContent("Waiting to start");
  });

  it("changes what Gmail may read with one toggle per scope, revision-checked", async () => {
    const client = fakeClient([gmail(), calendar()]);
    render(<SourcesPanel client={client} />);
    const toggle = await screen.findByRole("switch", { name: "Mail from people you write to often" });
    expect(toggle).not.toBeChecked();
    await act(async () => { fireEvent.click(toggle); });
    expect(client.calls).toContain(`consent:11111111-1111-4111-8111-111111111111:3:${JSON.stringify({ kind: "gmail", headers: true, receiptBodies: true, frequentContactBodies: true })}`);
  });

  it("forgets with exact counts, Pause offered as the gentler option, and Undo within 5 s", async () => {
    const client = fakeClient([gmail(), calendar()]);
    const onPause = vi.fn();
    render(<SourcesPanel client={client} onPause={onPause} />);
    const forgetButton = await screen.findByRole("button", { name: "Forget Gmail" });
    await act(async () => { fireEvent.click(forgetButton); });
    const dialog = await screen.findByRole("dialog", { name: "Forget what Brain learned from Gmail?" });
    expect(dialog).toHaveTextContent("1,200 items · 9 people · 4 subscriptions · 2 dates · 6 app entries");
    expect(dialog).toHaveTextContent("Your mail stays in Gmail");
    expect(dialog).toHaveTextContent("Matrix's access to Gmail is removed");
    expect(screen.getByRole("button", { name: "Pause instead" })).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Forget" })); });
    expect(client.calls).toContain("forget:11111111-1111-4111-8111-111111111111:3");
    const undoButton = await screen.findByRole("button", { name: "Undo" });
    await act(async () => { fireEvent.click(undoButton); });
    expect(client.calls).toContain("undo:11111111-1111-4111-8111-111111111111:4");
  });

  it("says nothing was learned yet and still offers to remove access", async () => {
    const client = fakeClient([gmail({ items: 0, discovered: 0 }), calendar()]);
    vi.mocked(client.forgetPreview).mockResolvedValue({ revision: 3, nothingLearned: true, counts: { items: 0, people: 0, subscriptions: 0, dates: 0, appRows: 0, reminders: 0, accessGrant: 1 } });
    render(<SourcesPanel client={client} />);
    const forgetButton = await screen.findByRole("button", { name: "Forget Gmail" });
    await act(async () => { fireEvent.click(forgetButton); });
    expect(await screen.findByRole("dialog")).toHaveTextContent("Nothing learned from Gmail yet");
  });

  it("keeps a dismissed Forget preview closed when its request finishes", async () => {
    const client = fakeClient([gmail(), calendar()]);
    const preview = await client.forgetPreview("gmail");
    let finish!: (value: typeof preview) => void;
    vi.mocked(client.forgetPreview).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    render(<SourcesPanel client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Forget Gmail" }));
    const dialog = screen.getByRole("dialog", { name: "Forget what Brain learned from Gmail?" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel", exact: true }));
    await act(async () => finish(preview));

    expect(screen.queryByRole("dialog", { name: "Forget what Brain learned from Gmail?" })).not.toBeInTheDocument();
    expect(client.forget).not.toHaveBeenCalled();
    expect(dialog.tagName).toBe("DIALOG");
  });

  it("keeps the original Undo offer after a temporary failure", async () => {
    const client = fakeClient([gmail(), calendar()]);
    vi.mocked(client.undoForget).mockRejectedValueOnce(new Error("temporary failure"));
    render(<SourcesPanel client={client} />);

    fireEvent.click(await screen.findByRole("button", { name: "Forget Gmail" }));
    const confirm = screen.getByRole("button", { name: "Forget", exact: true });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);
    fireEvent.click(await screen.findByRole("button", { name: "Undo", exact: true }));
    await screen.findByRole("alert");

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Undo", exact: true })); });
    expect(client.undoForget).toHaveBeenNthCalledWith(1, "11111111-1111-4111-8111-111111111111", 4);
    expect(client.undoForget).toHaveBeenNthCalledWith(2, "11111111-1111-4111-8111-111111111111", 4);
    expect(screen.queryByRole("button", { name: "Undo", exact: true })).not.toBeInTheDocument();
  });
});

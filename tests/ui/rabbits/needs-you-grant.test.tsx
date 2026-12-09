// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { RabbitsClientError } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { NeedsYouCard } from "../../../packages/ui/src/rabbits/NeedsYouCard.js";

// R.10 one-click grant (live Figma 3157:106538). Faults caught: "Grant and continue" that approves without saving the
// standing rule (or saves it and never approves), a once-only item that offers a standing grant, a stale profile
// revision that silently drops the grant, and "Ask me later" that approves anything.

afterEach(cleanup);
const at = new Date().toISOString();
const rabbitId = "bot_0123456789abcdef";
const review = { tool: "github.developer", account: null, audience: "direct", preview: "Push fix-ci to hamedmp/matrix-os" };
const push = {
  itemId: "in_needsyou001", need: "permissions" as const, title: "Approve before it continues", cause: "Push fix-ci", since: at,
  fix: { kind: "approve" as const, chatId: "chat_needsyou01", interactionId: "in_needsyou001", baseRevision: 3, review,
    grant: { persistent: true, actionClasses: ["push_code"], label: "Allow pushing code for Medic only" } },
};
const email = {
  ...push, itemId: "in_needsyou002",
  fix: { ...push.fix, interactionId: "in_needsyou002", grant: { persistent: false, actionClasses: [], label: "Allow this one step for Medic", onceOnly: "risky" as const } },
};

function client(items: unknown[]) {
  let pending = items;
  return {
    needsYou: vi.fn(async () => pending),
    approve: vi.fn(async () => { pending = []; }),
    grantNeed: vi.fn(async () => ({ ok: true as const, profile: {} })),
    snoozeNeed: vi.fn(async () => { pending = []; return { itemId: push.itemId, snoozedUntil: at }; }),
  };
}
const renderCard = (fake: ReturnType<typeof client>, onFixed = vi.fn()) =>
  render(<NeedsYouCard client={fake as unknown as RabbitsClient} rabbitId={rabbitId} profileRevision={7} onFixed={onFixed} />);

describe("NeedsYouCard grant (R.10)", () => {
  it("Grant and continue saves the standing rule for this rabbit, then approves the call", async () => {
    const fake = client([push]);
    const onFixed = vi.fn();
    renderCard(fake, onFixed);
    expect(await screen.findByText("Allow pushing code for Medic only")).toBeTruthy();
    // The whole action stays reviewable before any one-click answer.
    expect(screen.getByText("Push fix-ci to hamedmp/matrix-os")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Grant and continue" })); });
    expect(fake.grantNeed).toHaveBeenCalledWith(rabbitId, push.itemId, 7);
    expect(fake.approve).toHaveBeenCalledWith({ chatId: "chat_needsyou01", interactionId: push.itemId, baseRevision: 3 });
    expect(fake.grantNeed.mock.invocationCallOrder[0]).toBeLessThan(fake.approve.mock.invocationCallOrder[0]!);
    await waitFor(() => expect(onFixed).toHaveBeenCalled());
  });

  it("Grant once approves only this call and saves no rule", async () => {
    const fake = client([push]);
    renderCard(fake);
    const button = await screen.findByRole("button", { name: "Grant once" });
    await act(async () => { fireEvent.click(button); });
    expect(fake.approve).toHaveBeenCalledOnce();
    expect(fake.grantNeed).not.toHaveBeenCalled();
  });

  it("offers only Grant once when the server says the grant cannot stand", async () => {
    const fake = client([email]);
    renderCard(fake);
    expect(await screen.findByText("Allow this one step for Medic")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Grant and continue" })).toBeNull();
    expect(screen.getByRole("button", { name: "Grant once" })).toBeTruthy();
  });

  it("keeps the item and says why when the profile changed under the grant", async () => {
    const fake = client([push]);
    fake.grantNeed.mockResolvedValueOnce({ ok: false, conflict: {} } as never);
    const onFixed = vi.fn();
    renderCard(fake, onFixed);
    const button = await screen.findByRole("button", { name: "Grant and continue" });
    await act(async () => { fireEvent.click(button); });
    expect(fake.approve).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/settings changed/);
    // The profile reloads so the next try uses the current revision.
    expect(onFixed).toHaveBeenCalled();
    expect(screen.getByText("Allow pushing code for Medic only")).toBeTruthy();
  });

  it("says the rule was saved when only the approval failed, and keeps the item", async () => {
    const fake = client([push]);
    fake.approve.mockRejectedValueOnce(new RabbitsClientError("conflict"));
    renderCard(fake);
    const button = await screen.findByRole("button", { name: "Grant and continue" });
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByRole("alert").textContent).toMatch(/rule is saved/);
    expect(await screen.findByRole("button", { name: "Grant and continue" })).toBeTruthy();
  });

  it("Ask me later snoozes the item without approving it", async () => {
    const fake = client([push]);
    renderCard(fake);
    const button = await screen.findByRole("button", { name: "Ask me later" });
    await act(async () => { fireEvent.click(button); });
    expect(fake.snoozeNeed).toHaveBeenCalledWith(rabbitId, push.itemId);
    expect(fake.approve).not.toHaveBeenCalled();
    expect(fake.grantNeed).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("Allow pushing code for Medic only")).toBeNull());
  });
});

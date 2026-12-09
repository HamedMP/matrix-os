// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RabbitProfileSchema, type RabbitProfile } from "../../../packages/contracts/src/rabbits/index.js";
import { RabbitProfileView } from "../../../packages/ui/src/rabbits/RabbitProfileView.js";
import type { RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";

// R.10 focused card (live Figma 3157:106538). Faults caught: a waiting rabbit that opens on the full profile instead of
// the centred card, a card without the meter the need drains or without the whole action under review, answers on the
// card that skip the standing-rule save, a card that cannot be set aside, and copy promising delivery no producer sends.

afterEach(cleanup);
const at = new Date().toISOString();
const rabbitId = "bot_0123456789abcdef";
const meter = (value: number, blocking = false) => ({ value, blocking, asOf: at });
const medic: RabbitProfile = RabbitProfileSchema.parse({
  rabbitId, handle: "medic", name: "Medic", career: "Keeps CI green", isMatrixRabbit: false, scope: "personal",
  look: { colour: "tangerine", ears: "up", eyes: "pill", accessory: "none" }, status: { state: "needs_you", asOf: at },
  home: { computerId: null, label: "build-server", kind: "ssh" }, today: { kind: "unknown" }, revision: 7, createdAt: at, updatedAt: at,
  pronouns: null, purpose: null, aspirations: [], traitChips: [], autonomy: "ask_risky", actionOverrides: {}, pausedUntil: null,
  sliders: { careful_bold: 30, concise_thorough: 70, asks_does: 60, formal_casual: 80 },
  needs: { information: meter(80), permissions: meter(5, true), budget: meter(65), access: meter(100) },
});
const push = {
  itemId: "in_needsyou001", need: "permissions" as const, title: "Approve before it continues", cause: "Push fix-ci", since: at,
  fix: { kind: "approve" as const, chatId: "chat_needsyou01", interactionId: "in_needsyou001", baseRevision: 3,
    review: { tool: "github.developer", account: null, audience: "direct", preview: "Push fix-ci to hamedmp/matrix-os" },
    grant: { persistent: true, actionClasses: ["push_code"], label: "Allow pushing code for Medic only" } },
};

function client(items: unknown[]) {
  let pending = items;
  return {
    profile: vi.fn(async () => medic),
    list: vi.fn(async () => ({ rabbits: [], nextCursor: null, asOf: at })),
    lifeEvents: vi.fn(async () => []),
    skills: vi.fn(async () => []),
    memory: { list: vi.fn(async () => []) },
    needsYou: vi.fn(async () => pending),
    approve: vi.fn(async () => { pending = []; }),
    grantNeed: vi.fn(async () => ({ ok: true as const, profile: medic })),
    snoozeNeed: vi.fn(async () => { pending = []; return { itemId: push.itemId, snoozedUntil: at }; }),
  };
}
const open = (fake: ReturnType<typeof client>) =>
  render(<RabbitProfileView client={fake as unknown as RabbitsClient} rabbitId={rabbitId} onBack={() => undefined} />);

describe("Needs you focus card (R.10)", () => {
  it("opens a waiting rabbit on one centred card with its drained meter and the whole action", async () => {
    open(client([push]));
    const card = (await screen.findByRole("heading", { name: "Medic needs you" })).closest("section")!;
    expect(within(card).getByText("Keeps CI green · build-server")).toBeTruthy();
    expect(within(card).getByText("Needs you")).toBeTruthy();
    expect(card.querySelector('meter[aria-label="Permissions"]')?.getAttribute("value")).toBe("5");
    // Only the need this item drains; the other meters stay on the profile.
    expect(card.querySelector('meter[aria-label="Budget"]')).toBeNull();
    expect(within(card).getByText("Push fix-ci to hamedmp/matrix-os")).toBeTruthy();
    expect(within(card).getByText("Allow pushing code for Medic only")).toBeTruthy();
    expect(card.textContent).not.toMatch(/inbox|Slack|phone/i);
    // The full profile waits behind the card.
    expect(screen.queryByRole("tab", { name: "Profile" })).toBeNull();
  });

  it("Grant and continue saves the rule at the profile revision, approves, and returns to the profile", async () => {
    const fake = client([push]);
    open(fake);
    await screen.findByRole("heading", { name: "Medic needs you" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Grant and continue" })); });
    expect(fake.grantNeed).toHaveBeenCalledWith(rabbitId, push.itemId, 7);
    expect(fake.approve).toHaveBeenCalledWith({ chatId: "chat_needsyou01", interactionId: push.itemId, baseRevision: 3 });
    expect(await screen.findByRole("tab", { name: "Profile" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Medic needs you" })).toBeNull();
  });

  it("Escape sets the card aside and the profile keeps the same answers", async () => {
    const fake = client([push]);
    open(fake);
    const heading = await screen.findByRole("heading", { name: "Medic needs you" });
    fireEvent.keyDown(heading, { key: "Escape" });
    expect(await screen.findByRole("tab", { name: "Profile" })).toBeTruthy();
    const list = screen.getByRole("heading", { name: "Needs you" }).closest("section")!;
    expect(within(list).getByRole("button", { name: "Grant and continue" })).toBeTruthy();
    expect(fake.approve).not.toHaveBeenCalled();
  });

  it("a click beside the card sets it aside; a click inside does not", async () => {
    open(client([push]));
    const card = (await screen.findByRole("heading", { name: "Medic needs you" })).closest("section")!;
    fireEvent.mouseDown(card);
    expect(screen.getByRole("heading", { name: "Medic needs you" })).toBeTruthy();
    fireEvent.mouseDown(card.parentElement!);
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Medic needs you" })).toBeNull());
  });

  it("Ask me later snoozes without approving and opens the profile", async () => {
    const fake = client([push]);
    open(fake);
    await screen.findByRole("heading", { name: "Medic needs you" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask me later" })); });
    expect(fake.snoozeNeed).toHaveBeenCalledWith(rabbitId, push.itemId);
    expect(fake.approve).not.toHaveBeenCalled();
    expect(await screen.findByRole("tab", { name: "Profile" })).toBeTruthy();
  });

  it("a rabbit with nothing waiting opens straight on its profile", async () => {
    open(client([]));
    expect(await screen.findByRole("tab", { name: "Profile" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /needs you/ })).toBeNull();
  });
});

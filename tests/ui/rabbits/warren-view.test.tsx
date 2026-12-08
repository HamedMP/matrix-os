// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WarrenSchema, type Warren } from "../../../packages/contracts/src/rabbits/index.js";
import { WarrenView } from "../../../packages/ui/src/rabbits/warren/WarrenView.js";
import type { RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";

afterEach(cleanup);
const at = new Date().toISOString();
const warren = (overrides: Partial<Warren> = {}): Warren => WarrenSchema.parse({
  warrenId: "wrn_0123456789abcdef", name: "Release crew", revision: 3, rabbitIds: [], people: 2, members: [], memory: [{ itemId: "wmm_0123456789abcdef", text: "Release day is Tuesday", createdAt: at }],
  cards: [{ cardId: "wcd_0123456789abcdef", title: "Draft notes for 0.1.33", column: "up_next", rank: 1, assignee: null, revision: 1, updatedAt: at }], ...overrides,
});

describe("WarrenView (R.6)", () => {
  it("renders the four columns with honest empty states, memory and the people count", async () => {
    const client = { warrens: { get: vi.fn(async () => warren()) } } as unknown as RabbitsClient;
    render(<WarrenView client={client} warrenId="wrn_0123456789abcdef" rabbits={[]} onBack={() => undefined} />);
    expect(await screen.findByText("Draft notes for 0.1.33")).toBeTruthy();
    expect(screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"))).toEqual(["Up next", "Doing", "Waiting on people", "Done today"]);
    expect(screen.getByText("Nothing finished today")).toBeTruthy();
    expect(screen.getByText("Release day is Tuesday")).toBeTruthy();
    expect(screen.getByText("Warren · 0 rabbits, 2 people")).toBeTruthy();
  });

  it("moves a card at once and sends the move against its revision", async () => {
    const moveCard = vi.fn(async () => ({ cardId: "wcd_0123456789abcdef", title: "Draft notes for 0.1.33", column: "doing", rank: 1, assignee: null, revision: 2, updatedAt: at }));
    const client = { warrens: { get: vi.fn(async () => warren()), moveCard } } as unknown as RabbitsClient;
    render(<WarrenView client={client} warrenId="wrn_0123456789abcdef" rabbits={[]} onBack={() => undefined} />);
    const select = await screen.findByRole("combobox", { name: "Move Draft notes for 0.1.33" });
    await act(async () => { fireEvent.change(select, { target: { value: "doing" } }); });
    expect(moveCard).toHaveBeenCalledWith("wrn_0123456789abcdef", "wcd_0123456789abcdef", { baseRevision: 1, column: "doing" });
  });
});

// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../../../../home/apps/chores/src/App";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "MatrixOS");
});

it.each(["old host", "old gateway"])("keeps both assignments and the pending request on an %s", async (version) => {
  const chores = [
    { id: "bins", name: "Bins", assignee: "You", day: 0, weight: 1 },
    { id: "laundry", name: "Laundry", assignee: "Sam", day: 2, weight: 1 },
  ];
  const swap = { id: "swap-1", chore_id: "bins", with_chore_id: "laundry", status: "requested" };
  const update = vi.fn(async (_table: string, id: string, change: { assignee?: string }) => {
    if (id === "laundry") throw new Error("Second assignment failed");
    if (id === "bins" && change.assignee) chores[0]!.assignee = change.assignee;
    return { ok: true };
  });
  Object.defineProperty(window, "MatrixOS", {
    configurable: true,
    value: { db: {
      find: async (table: string) => table === "chores" ? chores : table === "swaps" ? [swap] : [],
      findOne: async () => swap,
      update,
      ...(version === "old gateway" ? { personalWritesAvailable: async () => false, acceptChoreSwap: vi.fn() } : {}),
    } },
  });
  render(<App />);

  expect(await screen.findByText("Swap Bins for Laundry this week?")).toBeVisible();
  const accept = screen.queryByRole("button", { name: "Swap", exact: true });
  if (accept) await act(async () => { fireEvent.click(accept); });

  expect(chores.map(chore => chore.assignee)).toEqual(["You", "Sam"]);
  expect(swap.status).toBe("requested");
  expect(update).not.toHaveBeenCalled();
  expect(screen.getByText("Swapping chores is temporarily unavailable.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Swap a chore" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Not this week" })).toBeEnabled();
});

it("sends raw ordered assignees and reloads the rota after an already accepted swap", async () => {
  let chores = [
    { id: "bins", name: "Bins", assignee: null as string | null, day: 0, weight: 1 },
    { id: "laundry", name: "Laundry", assignee: "Sam", day: 2, weight: 1 },
  ];
  let swap = { id: "swap-1", chore_id: "laundry", with_chore_id: "bins", status: "requested" };
  const acceptChoreSwap = vi.fn()
    .mockResolvedValueOnce({ ok: false, reason: "stale" })
    .mockImplementationOnce(async () => {
      chores = [{ ...chores[0]!, assignee: "Sam" }, { ...chores[1]!, assignee: null }];
      swap = { ...swap, status: "accepted" };
      return { ok: true, outcome: "already_accepted", swapId: swap.id };
    });
  const update = vi.fn();
  Object.defineProperty(window, "MatrixOS", {
    configurable: true,
    value: { db: {
      find: async (table: string) => table === "chores" ? chores : table === "swaps" ? [swap] : [],
      personalWritesAvailable: async () => true,
      acceptChoreSwap,
      update,
    } },
  });
  render(<App />);

  const accept = await screen.findByRole("button", { name: "Swap", exact: true });
  await act(async () => { fireEvent.click(accept); });
  expect(screen.getByRole("alert")).toHaveTextContent("The swap changed. Check the refreshed rota before trying again.");
  expect(screen.getByRole("button", { name: "Bins: You, mark done" })).toBeVisible();
  expect(acceptChoreSwap).toHaveBeenCalledExactlyOnceWith({
    swapId: "swap-1", chore: { id: "laundry", assignee: "Sam" }, withChore: { id: "bins", assignee: null },
  });

  await act(async () => { fireEvent.click(accept); });
  expect(screen.getByRole("button", { name: "Bins: Sam, mark done" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Laundry: You, mark done" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Swap", exact: true })).not.toBeInTheDocument();
  expect(acceptChoreSwap).toHaveBeenCalledTimes(2);
  expect(update).not.toHaveBeenCalled();
});

it("keeps a stale capability from submitting a request the gateway can no longer accept", async () => {
  const rows = [
    { id: "bins", name: "Bins", assignee: "You", day: 0, weight: 1 },
    { id: "laundry", name: "Laundry", assignee: "Sam", day: 2, weight: 1 },
  ];
  const personalWritesAvailable = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const insert = vi.fn();
  Object.defineProperty(window, "MatrixOS", {
    configurable: true,
    value: { db: {
      find: async (table: string) => table === "chores" ? rows : [],
      personalWritesAvailable, acceptChoreSwap: vi.fn(), insert,
    } },
  });
  render(<App />);

  const start = await screen.findByRole("button", { name: "Swap a chore" });
  await act(async () => { fireEvent.click(start); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask for the swap" })); });

  expect(insert).not.toHaveBeenCalled();
  expect(personalWritesAvailable).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Swapping chores is temporarily unavailable.")).toBeVisible();
  expect(screen.queryByRole("form", { name: "Request a swap" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Bins: You, mark done" })).toBeVisible();
});

it("reloads the accepted assignments when a stale card cannot decline the swap", async () => {
  let rows = [
    { id: "bins", name: "Bins", assignee: "You", day: 0, weight: 1 },
    { id: "laundry", name: "Laundry", assignee: "Sam", day: 2, weight: 1 },
  ];
  let swap = { id: "swap-1", chore_id: "bins", with_chore_id: "laundry", status: "requested" };
  const update = vi.fn(async () => {
    rows = [{ ...rows[0]!, assignee: "Sam" }, { ...rows[1]!, assignee: "You" }];
    swap = { ...swap, status: "accepted" };
    throw new Error("Synthetic rejected decline response");
  });
  Object.defineProperty(window, "MatrixOS", {
    configurable: true,
    value: { db: {
      find: async (table: string) => table === "chores" ? rows : table === "swaps" ? [swap] : [],
      personalWritesAvailable: async () => true, acceptChoreSwap: vi.fn(), update,
    } },
  });
  render(<App />);

  const decline = await screen.findByRole("button", { name: "Not this week" });
  await act(async () => { fireEvent.click(decline); });

  expect(update).toHaveBeenCalledExactlyOnceWith("swaps", "swap-1", { status: "declined" });
  expect(screen.queryByRole("button", { name: "Not this week" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Bins: Sam, mark done" })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't decline the swap. Check the refreshed rota.");
});

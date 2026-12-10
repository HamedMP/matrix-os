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

it("keeps both assignments and the pending request when the app has no atomic swap", async () => {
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

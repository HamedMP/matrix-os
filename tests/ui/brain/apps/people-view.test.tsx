// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../../../../home/apps/brain-people/src/App";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "MatrixOS");
});

it("keeps both records when People has only the single-row app database bridge", async () => {
  const rows = [
    { id: "primary", name: "Sam Reed", notes: "Call after the holidays." },
    { id: "duplicate", name: "Sam R.", notes: "Ask about the new house." },
  ];
  const update = vi.fn().mockResolvedValue({ ok: false });
  const remove = vi.fn(async (_table: string, id: string) => {
    const index = rows.findIndex(row => row.id === id);
    if (index >= 0) rows.splice(index, 1);
    return { ok: true };
  });
  Object.defineProperty(window, "MatrixOS", {
    configurable: true,
    value: { db: { find: async () => rows, update, delete: remove } },
  });
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: /Sam Reed$/ }));
  const duplicate = screen.queryByLabelText("Same person as…");
  if (duplicate) fireEvent.change(duplicate, { target: { value: "duplicate" } });
  const merge = screen.queryByRole("button", { name: "Merge into Sam" });
  if (merge) await act(async () => { fireEvent.click(merge); });

  expect(remove).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  expect(screen.getByText("Merging is temporarily unavailable.")).toBeVisible();
  expect(screen.getByText("Call after the holidays.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Sam R\.$/ }));
  expect(screen.getByText("Ask about the new house.")).toBeVisible();
});

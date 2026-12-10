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

it.each(["old host", "old gateway"])("keeps both records when People runs on an %s", async (version) => {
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
    value: { db: {
      find: async () => rows, update, delete: remove,
      ...(version === "old gateway" ? { personalWritesAvailable: async () => false, mergePeople: vi.fn() } : {}),
    } },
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

it("keeps both people on a note-length conflict and merges only through the available atomic bridge", async () => {
  const primary = {
    id: "primary", name: "Sam Reed", relation: null, last_contact_on: null, last_contact_channel: null,
    rhythm_days: null, birthday: null, since: null, notes: " Primary note ",
  };
  const duplicate = {
    id: "duplicate", name: "Sam R.", relation: "Friend", last_contact_on: "2026-12-01", last_contact_channel: null,
    rhythm_days: 14, birthday: null, since: null, notes: "Second note",
  };
  let rows: Record<string, unknown>[] = [
    { ...primary, updated_at: "fixture-primary" }, { ...duplicate, updated_at: "fixture-duplicate" },
  ];
  const person = { ...primary, notes: " Primary note \nSecond note" };
  const mergePeople = vi.fn()
    .mockResolvedValueOnce({ ok: false, reason: "notes_too_long" })
    .mockImplementationOnce(async () => {
      rows = [person];
      return { ok: true, person, removedId: duplicate.id };
    });
  const update = vi.fn();
  const remove = vi.fn();
  Object.defineProperty(window, "MatrixOS", {
    configurable: true,
    value: { db: { find: async () => rows, personalWritesAvailable: async () => true, mergePeople, update, delete: remove } },
  });
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: /Sam Reed$/ }));
  fireEvent.change(await screen.findByLabelText("Same person as…"), { target: { value: duplicate.id } });
  const merge = screen.getByRole("button", { name: "Merge into Sam" });
  await act(async () => { fireEvent.click(merge); });

  expect(screen.getByRole("alert")).toHaveTextContent("The combined notes are too long. Shorten either note and try again.");
  expect(screen.getByRole("button", { name: /Sam R\.$/ })).toBeVisible();
  expect(screen.getByText("Primary note")).toBeVisible();
  expect(mergePeople).toHaveBeenCalledExactlyOnceWith({ keep: primary, duplicate });

  await act(async () => { fireEvent.click(merge); });
  expect(screen.queryByRole("button", { name: /Sam R\.$/ })).not.toBeInTheDocument();
  expect(screen.getByText("Primary note Second note")).toBeVisible();
  expect(mergePeople).toHaveBeenCalledTimes(2);
  expect(update).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

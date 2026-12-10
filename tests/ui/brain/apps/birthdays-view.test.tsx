// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../../../../home/apps/birthdays/src/App";

const birthday = {
  id: "local-date", name: "Sam Ortiz", kind: "birthday", month: 12, day: 19, year: null,
  note: "Housemate", gift_ideas: [], remind_two_weeks: true, remind_two_days: true, remind_on_day: true,
};

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "MatrixOS");
});

it("keeps a gift idea in the editor after a refused write", async () => {
  let date: { gift_ideas: string[] } = birthday;
  const update = vi.fn().mockResolvedValueOnce({ ok: false }).mockImplementationOnce(async (_table, _id, patch) => {
    date = { ...date, ...patch };
    return { ok: true };
  });
  Object.defineProperty(window, "MatrixOS", {
    configurable: true,
    value: { db: { find: async () => [date], update } },
  });
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: /Sam Ortiz/ }));
  const gift = screen.getByLabelText("Gift idea");
  fireEvent.change(gift, { target: { value: "A chalk bag" } });
  const form = gift.closest("form")!;
  await act(async () => { fireEvent.submit(form); });
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save dates. Try again.");
  expect(gift).toHaveValue("A chalk bag");
  expect(screen.queryByRole("button", { name: "Remove A chalk bag" })).not.toBeInTheDocument();
  await act(async () => { fireEvent.submit(form); });
  expect(screen.getByRole("button", { name: "Remove A chalk bag" })).toBeVisible();
  expect(gift).toHaveValue("");
  expect(update).toHaveBeenLastCalledWith("dates", "local-date", { gift_ideas: ["A chalk bag"] });
});

it("shows the upcoming date's saved reminder preferences without promising delivery", async () => {
  Object.defineProperty(window, "MatrixOS", {
    configurable: true,
    value: { db: { find: async () => [birthday] } },
  });
  render(<App />);

  const reminders = screen.getByRole("complementary", { name: "Reminders" });
  expect(await within(reminders).findByRole("heading", { name: "Remind me · Sam Ortiz" })).toBeVisible();
  expect(within(reminders).getByRole("switch", { name: "2 weeks before" })).toBeChecked();
  expect(within(reminders).getByText("Reminder delivery is unavailable.")).toBeVisible();
});

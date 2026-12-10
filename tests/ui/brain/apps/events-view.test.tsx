// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../../../../home/apps/events/src/App";
import { todayLocal } from "../../../../home/apps/events/src/model";

const event = { id: "local-event", title: "Walk", date: todayLocal(), time: "15:00", place: "Park", notes: "" };

function attach(db: Record<string, unknown>) {
  Object.defineProperty(window, "MatrixOS", { configurable: true, value: { db } });
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "MatrixOS");
});

it("keeps the edited event open when storage refuses the save", async () => {
  const update = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
  attach({ find: async () => [event], update });
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: /Walk/ }));
  const form = screen.getByRole("form", { name: "Edit event" });
  fireEvent.change(within(form).getByLabelText("Where"), { target: { value: "River" } });
  const save = within(form).getByRole("button", { name: "Save" });
  await act(async () => { fireEvent.click(save); });
  expect(within(form).getByRole("alert")).toHaveTextContent("Couldn't save this event. Try again.");
  expect(within(form).getByLabelText("Where")).toHaveValue("River");
  await act(async () => { fireEvent.click(save); });
  expect(screen.queryByRole("form", { name: "Edit event" })).not.toBeInTheDocument();
});

it("displays fixture provenance and invites a calendar connection when no write port exists", async () => {
  attach({ find: async () => [event] });
  render(<App sources={{
    upcoming: [
      { ...event, id: "source-event", title: "Dentist", source: "Calendar" },
      { ...event, id: "later-event", title: "Trip to Lisbon", date: "2099-05-14", source: "Mail" },
    ],
    foundInMail: [{ id: "ticket", title: "Lisbon Jazz Trio", date: event.date, detail: "2 tickets" }],
    leaveBy: { time: "09:35", detail: "Dentist at 10:00" },
  }} />);

  expect(await screen.findByRole("heading", { name: "Found in Mail, not in Calendar" })).toBeVisible();
  expect(screen.getByText("Calendar", { exact: true })).toBeVisible();
  expect(screen.getByText(/Lisbon Jazz Trio/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Add to calendar" })).toBeDisabled();
  expect(screen.getByText("Calendar editing is unavailable.")).toBeVisible();
  expect(screen.getByText("Leave by 09:35")).toBeVisible();
  expect(screen.getByText("Trip to Lisbon")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Week" }));
  expect(screen.queryByText("Trip to Lisbon")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "List" }));
  expect(screen.getByText("Trip to Lisbon")).toBeVisible();
});

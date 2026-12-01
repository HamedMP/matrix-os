// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ProviderError } from "../../../../home/apps/_shared/office-accounts/types/calendar";
import { createMemoryPersistence } from "../../../../home/apps/calendar/src/model/preferences";
import { createCalendarStore } from "../../../../home/apps/calendar/src/model/store";
import { CalendarApp } from "../../../../home/apps/calendar/src/ui/CalendarApp";
import { calendarInfo, FakeCalendarProvider } from "../model/fake-provider";
import { ACCOUNT, NOW, baseEvents, settle } from "./helpers";

afterEach(cleanup);

const OTHER = { id: "microsoft:me@work.example", provider: "microsoft" as const, address: "me@work.example", displayName: "Office" };

async function setupWithUnreadAccount() {
  const provider = new FakeCalendarProvider([calendarInfo("work", { name: "Work", primary: true })]);
  provider.events = baseEvents();
  const unread = new FakeCalendarProvider([]);
  unread.listCalendars = async () => {
    throw new ProviderError("failed");
  };
  const store = createCalendarStore({
    connect: async () => [{ account: ACCOUNT, provider }, { account: OTHER, provider: unread }],
    persistence: createMemoryPersistence({ preferences: { timeZone: "America/New_York" } }),
    now: () => NOW,
    log: () => undefined,
  });
  render(<CalendarApp store={store} now={() => NOW} />);
  await act(async () => {
    await store.init();
  });
  return { store };
}

// Outcome: with an account unread, the composer says which and offers no suggested time that could clash with it.
// Fault: suggestions are drawn from the accounts that loaded only, over the unread account's meetings.
describe("event composer: an account whose calendars did not load", () => {
  it("warns about the account and disables suggestions", async () => {
    await setupWithUnreadAccount();
    fireEvent.keyDown(screen.getByRole("group", { name: /Time grid/ }), { key: "Enter" });
    const composer = screen.getByRole("form", { name: "New event" });
    const guests = within(composer).getByLabelText("Guests");
    fireEvent.change(guests, { target: { value: "ana@example.com" } });
    fireEvent.keyDown(guests, { key: "Enter" });
    await settle();
    const assistant = within(composer).getByRole("region", { name: "Scheduling assistant" });
    expect(within(assistant).getByRole("alert").textContent).toContain("Couldn't read me@work.example — times may clash. Refresh to try again.");
    expect((within(assistant).getByRole("button", { name: "Find times again" }) as HTMLButtonElement).disabled).toBe(true);
    expect(assistant.querySelectorAll(".cal-assistant__slot")).toHaveLength(0);
  });
});

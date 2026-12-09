// @vitest-environment jsdom
/**
 * The Calendar Today home (spec 2788 CAL-2, CAL-3; Figma H.4) behind the
 * office flag: it opens first with the flag on and never with it off, Approve
 * opens the composer without creating anything, and Decline waits 5 s with
 * Undo before the proposal is dismissed.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearOfficeHomeMemory } from "../../../../home/apps/_shared/office-ui/home/office-home-client";
import { render } from "@testing-library/react";
import React from "react";
import App from "../../../../home/apps/calendar/src/App";
import { createMemoryPersistence } from "../../../../home/apps/calendar/src/model/preferences";
import { createCalendarStore } from "../../../../home/apps/calendar/src/model/store";
import { CalendarApp } from "../../../../home/apps/calendar/src/ui/CalendarApp";
import { CalendarHome, DECLINE_UNDO_MS } from "../../../../home/apps/calendar/src/ui/home/CalendarHome";
import { ACCOUNT, NOW, setup, settle } from "./helpers";
import { FakeMatrixOS } from "../app-flow-bridge";
import { calendarInfo, FakeCalendarProvider } from "../model/fake-provider";
import { event } from "../model/fixtures";

afterEach(() => { cleanup(); clearOfficeHomeMemory(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const on = { features: { office_v2: true } };
const proposal = { id: "p1", start: "2026-11-25T16:00:00Z", end: "2026-11-25T16:30:00Z", title: "Kickoff with Ana", note: "Ana asked for a kickoff" };

describe("Calendar Today home", () => {
  // Fault: the flag off (or undecided) still shows the new home.
  it("keeps the shipped week view with the flag off or undecided", async () => {
    await setup({ officeBridge: { features: { office_v2: null } } });
    expect(screen.queryByRole("heading", { name: /^Today/ })).toBeNull();
    expect(screen.getByRole("toolbar", { name: "Calendar" })).toBeTruthy();
  });

  // Fault: the flag on does not open on Today, or Today misses its sections.
  it("opens on Today with the timeline, To approve and Upcoming", async () => {
    const { store } = await setup({ officeBridge: on });
    act(() => { store.receiveProposals([proposal]); });
    await settle();
    expect(screen.getByRole("heading", { name: /^Today/ })).toBeTruthy();
    expect(screen.getByText("Standup")).toBeTruthy();
    expect(screen.getByText("Now")).toBeTruthy();
    expect(screen.getByRole("heading", { name: /To approve/ }).textContent).toContain("1");
    expect(screen.getByRole("heading", { name: "Upcoming" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open week view" }));
    expect(screen.getByRole("toolbar", { name: "Calendar" })).toBeTruthy();
    // Fault: coming back from another week draws that week's events as today.
    act(() => { store.shift(1); });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Today home" }));
    expect(screen.getByRole("heading", { name: /^Today/ })).toBeTruthy();
    await settle();
    expect(screen.getByText("Standup")).toBeTruthy();
  });

  // Fault: Approve creates an event or sends an invite without the owner's confirm.
  it("Approve opens the composer and creates nothing", async () => {
    const { store, provider } = await setup({ officeBridge: on });
    act(() => { store.receiveProposals([proposal]); });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    const form = screen.getByRole("form", { name: /New event/ });
    expect((form.querySelector("input[aria-label='Title'], input") as HTMLInputElement).value).toBe("Kickoff with Ana");
    expect(provider.callsTo("createEvent")).toHaveLength(0);
  });

  // Fault: Decline dismisses at once with no undo, or Undo does not bring it back.
  it("Decline waits 5 s with Undo before dismissing the proposal", async () => {
    const { store } = await setup({ officeBridge: on });
    act(() => { store.receiveProposals([proposal]); });
    await settle();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(screen.queryByText("Kickoff with Ana", { selector: ".cal-home__approval-title" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByText("Kickoff with Ana", { selector: ".cal-home__approval-title" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    act(() => { vi.advanceTimersByTime(4_900); });
    expect(store.getSnapshot().proposals).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(200); });
    expect(store.getSnapshot().proposals).toHaveLength(0);
  });

  // Fault: a second Decline, or leaving the home, cancels the first Decline without Undo.
  // Fault (Codex P1): switching to Week dismissed the proposals at once and took Undo away.
  it("keeps every pending Decline and its Undo through a switch to Week, then applies them", async () => {
    const { store } = await setup({ officeBridge: on });
    act(() => { store.receiveProposals([proposal, { ...proposal, id: "p2", start: "2026-11-26T16:00:00Z", end: "2026-11-26T16:30:00Z", title: "Review with Bo" }]); });
    await settle();
    vi.useFakeTimers();
    const [first, second] = screen.getAllByRole("button", { name: "Decline" });
    fireEvent.click(first!);
    fireEvent.click(second!);
    expect(screen.getByText("2 proposals declined")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open week view" }));
    expect(store.getSnapshot().proposals).toHaveLength(2);
    // Fault (Codex P1): during Undo the declined proposals still drew on the grid and could open the composer.
    expect(document.querySelectorAll("[data-proposal-id]")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(document.querySelectorAll("[data-proposal-id]")).toHaveLength(1);
    expect(screen.getByText("Proposal declined")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(5_100); });
    expect(store.getSnapshot().proposals.map((item) => item.title)).toEqual(["Review with Bo"]);
  });
});

describe("Calendar Today home coverage (Codex P1)", () => {
  // Fault: a hidden calendar's meetings are never read, yet Today draws that time as Free.
  it("shows no Free time while a calendar is hidden, and says why", async () => {
    const { store } = await setup({ officeBridge: on });
    await settle();
    expect(screen.getAllByText(/^Free ·/).length).toBeGreaterThan(0);
    act(() => { store.setCalendarVisible("family", false); });
    await settle();
    expect(screen.queryAllByText(/^Free ·/)).toHaveLength(0);
    expect(screen.getByText(/Free time isn't shown/)).toBeTruthy();
  });

  // Fault (Codex P1): with a calendar hidden, To approve still read "no clash" for a proposal.
  it("says a proposal's clashes couldn't be checked while a calendar is hidden", async () => {
    const { store } = await setup({ officeBridge: on });
    act(() => { store.receiveProposals([proposal]); });
    await settle();
    expect(screen.queryByText("Couldn't check clashes for this day.")).toBeNull();
    act(() => { store.setCalendarVisible("family", false); });
    await settle();
    expect(screen.getByText("Couldn't check clashes for this day.")).toBeTruthy();
  });
});

describe("Calendar Today home reads its own day (Codex P1)", () => {
  // Fault: with the grid left in a Mon–Fri Work Week, Today on a Saturday read nothing for
  // Saturday and drew it as Free.
  it("shows Saturday's meeting, and no Free time over it, when the grid is a work week", async () => {
    const saturday = Date.parse("2026-11-28T15:00:00Z"); // Saturday 10:00 in New York
    await setup({
      officeBridge: on, now: saturday, preferences: { view: "workWeek" },
      events: [event({ id: "work/sat", calendarId: "work", title: "Saturday review", start: "2026-11-28T17:00:00Z", end: "2026-11-28T18:00:00Z" })],
    });
    await settle();
    await waitFor(() => expect(screen.getByText("Saturday review")).toBeTruthy());
    expect(screen.queryAllByText(/^Free ·/).map((node) => node.textContent)).not.toContain("Free · 8 h");
  });
});

describe("Calendar Today home freshness (Codex P1)", () => {
  it("checks a shared calendar again when a different account starts serving it", async () => {
    const empty = new FakeCalendarProvider([calendarInfo("shared")]);
    const busy = new FakeCalendarProvider([calendarInfo("shared")]);
    const other = { ...ACCOUNT, id: "google:other@example.com", address: "other@example.com", displayName: "Other account" };
    const meeting = event({ id: "shared/review", calendarId: "shared", title: "Shared review", start: "2026-11-23T17:00:00Z", end: "2026-11-23T18:00:00Z" });
    busy.events = [meeting];
    let serving = { account: ACCOUNT, provider: empty };
    const store = createCalendarStore({
      connect: async () => [serving],
      persistence: createMemoryPersistence({ preferences: { timeZone: "America/New_York" } }),
      now: () => NOW,
    });
    render(<CalendarApp store={store} now={() => NOW} officeBridge={on} />);
    await act(() => store.init());
    expect(await screen.findByText("Free · 8 h")).toBeTruthy();

    empty.holdReads = true;
    empty.events = [{ ...meeting, id: "shared/older", title: "Previous account review" }];
    let previousRead!: Promise<void>;
    await act(async () => { previousRead = store.loadEvents({ force: true }); });
    serving = { account: other, provider: busy };
    busy.holdReads = true;
    let switching!: Promise<void>;
    await act(async () => { switching = store.loadAccounts(); });
    expect.soft(screen.queryByText("Free · 8 h")).toBeNull();
    expect.soft(busy.callsTo("listEvents").length).toBeGreaterThan(0);
    await act(async () => { busy.holdReads = false; busy.releaseReads(); await switching; });
    await act(async () => { empty.holdReads = false; empty.releaseReads(); await previousRead; });
    expect.soft(store.getSnapshot().events.map((item) => item.title)).toEqual(["Shared review"]);
    expect(screen.getByText("Shared review")).toBeTruthy();
  });

  // Fault: Today read once and kept showing that read while it stayed open.
  it("reads its day again when the window comes back", async () => {
    const { store } = await setup({ officeBridge: on, preferences: { view: "day" } });
    await settle();
    cleanup();
    const read = vi.fn(store.readEventRange);
    render(<CalendarHome state={store.getSnapshot()} now={NOW} canCreate onView={() => undefined} onNew={() => undefined}
      onProposal={() => undefined} onDecline={async () => undefined} readEvents={read}
      declines={{ declining: [], limitReached: false, start: vi.fn(), undo: vi.fn() }} />);
    await settle();
    const before = read.mock.calls.length;
    act(() => { window.dispatchEvent(new Event("focus")); });
    await settle();
    expect(read.mock.calls.length).toBeGreaterThan(before);
  });

  // Fault: after connecting a calendar in Settings the empty home had no way to check again.
  it("offers Check again on the empty home, which reloads the accounts", async () => {
    const { store } = await setup({ accounts: false, officeBridge: on });
    const loadAccounts = vi.spyOn(store, "loadAccounts");
    const card = screen.getByRole("region", { name: "Connect a calendar" });
    fireEvent.click(within(card).getByRole("button", { name: "Check again" }));
    expect(loadAccounts).toHaveBeenCalled();
  });
});

it("restores a failed decline and lets the owner retry the stored deletion", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  const bridge = Object.assign(new FakeMatrixOS(), on);
  const row = { id: proposal.id, title: proposal.title, start_at: proposal.start, end_at: proposal.end };
  bridge.tables.calendar_proposals.push(row);
  const pending = Promise.withResolvers<{ ok: true }>();
  const remove = vi.spyOn(bridge.db, "delete").mockImplementationOnce(() => pending.promise);
  vi.stubGlobal("MatrixOS", bridge);
  const app = render(<App />);
  const title = () => screen.queryByText(proposal.title, { selector: ".cal-home__approval-title" });
  await screen.findByText(proposal.title, { selector: ".cal-home__approval-title" });
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
  fireEvent.click(screen.getByRole("button", { name: "Decline" }));
  await act(() => vi.advanceTimersByTimeAsync(DECLINE_UNDO_MS));
  expect(remove).toHaveBeenCalledWith("calendar_proposals", proposal.id);
  expect.soft(screen.queryByText("Declining proposal…")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  const nextRow = { ...row, id: "p2", title: "Next review", start_at: "2026-11-26T16:00:00Z", end_at: "2026-11-26T16:30:00Z" };
  await act(() => bridge.writeRow("calendar_proposals", nextRow));
  expect(screen.getByText(nextRow.title, { selector: ".cal-home__approval-title" })).toBeTruthy();
  expect(title()).toBeNull();

  await act(async () => { pending.reject(new Error("storage unavailable")); });
  expect.soft(title()).toBeTruthy();
  const retry = screen.getByRole("button", { name: "Retry" });
  await act(async () => { fireEvent.click(retry); });
  expect(bridge.tables.calendar_proposals).toEqual([nextRow]);
  expect(title()).toBeNull();
  app.unmount();
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  render(<App />);
  expect(await screen.findByText(nextRow.title, { selector: ".cal-home__approval-title" })).toBeTruthy();
  expect(title()).toBeNull();
});

describe("Calendar Today home Upcoming", () => {
  // Fault: with the grid left in Day view, Upcoming sees only today and says nothing else is on.
  it("lists the next days even when the grid was left in Day view", async () => {
    await setup({ officeBridge: on, preferences: { view: "day" } });
    await settle();
    const upcomingSection = screen.getByRole("heading", { name: "Upcoming" }).closest("section")!;
    await waitFor(() => expect(within(upcomingSection).getByText(/^Dinner/)).toBeTruthy());
    expect(within(upcomingSection).queryByText("Nothing else this week.")).toBeNull();
  });

  // Fault: a proposal for tomorrow is checked only against today's events and shows no clash.
  it("names tomorrow's clash for a proposal while the grid is in Day view", async () => {
    const { store } = await setup({ officeBridge: on, preferences: { view: "day" } });
    act(() => { store.receiveProposals([{ ...proposal, id: "p-dinner", title: "Late sync", start: "2026-11-24T23:15:00Z", end: "2026-11-24T23:45:00Z" }]); });
    await settle();
    await waitFor(() => expect(screen.getByText("Clashes with Dinner")).toBeTruthy());
  });

  // Fault (Codex r8 P1 3): one account's failed read marked every account "couldn't check" and hid
  // the healthy account's meetings on Today.
  it("keeps the healthy account checked when another account's read fails, and shows no Free time", async () => {
    const familyAccount = { id: "google:family@example.com", provider: "google" as const, address: "family@example.com", displayName: "Family account" };
    const work = new FakeCalendarProvider([calendarInfo("work", { name: "Work", primary: true })]);
    work.events = [event({ id: "work/standup", calendarId: "work", title: "Standup", start: "2026-11-23T16:00:00Z", end: "2026-11-23T16:30:00Z" })];
    const family = new FakeCalendarProvider([calendarInfo("kids", { name: "Kids", primary: true, accountId: familyAccount.id })]);
    family.listEvents = async () => { throw new Error("family unreadable"); };
    const store = createCalendarStore({
      connect: async () => [{ account: ACCOUNT, provider: work }, { account: familyAccount, provider: family }],
      persistence: createMemoryPersistence({ preferences: { timeZone: "America/New_York" } }),
      now: () => NOW,
      log: () => undefined,
    });
    await act(async () => { await store.init(); });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<CalendarHome state={store.getSnapshot()} now={NOW} canCreate onView={() => undefined} onNew={() => undefined}
      onProposal={() => undefined} onDecline={async () => undefined} readEvents={store.readEventRange}
      declines={{ declining: [], limitReached: false, start: vi.fn(), undo: vi.fn() }} />);
    await settle();
    const freeBusy = screen.getByRole("heading", { name: /Free-busy across accounts/ }).closest("section")!;
    await waitFor(() => expect(within(freeBusy).getByRole("img", { name: /Work account: 1 busy block today/ })).toBeTruthy());
    const familyRow = within(freeBusy).getByText("Family account").closest("li")!;
    expect(within(familyRow).getByText("couldn't check")).toBeTruthy();
    expect(screen.getAllByText("Standup").length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/^Free ·/)).toHaveLength(0);
    expect(screen.getByText(/one account couldn't be fully checked/)).toBeTruthy();
    // Fault (Codex r10 P1 8): the store answers a failed provider read with `uncovered`, which Today
    // treated as ready, so no Retry was offered. Retry reads the unread account and keeps the rest.
    family.listEvents = FakeCalendarProvider.prototype.listEvents.bind(family);
    const todaySection = screen.getByRole("heading", { name: /^Today/ }).closest("section")!;
    fireEvent.click(within(todaySection).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(within(freeBusy).getByRole("img", { name: /Family account: 0 busy blocks today/ })).toBeTruthy());
    expect(screen.getAllByText("Standup").length).toBeGreaterThan(0);
    expect(within(todaySection).queryByRole("button", { name: "Retry" })).toBeNull();
  });

  // Fault (Codex r8 P2): Calendars (n) took the owner to Week instead of showing the calendars on Today.
  it("shows the calendars on Today when Calendars is pressed, and hides one there", async () => {
    const { store } = await setup({ officeBridge: on });
    await settle();
    const toggle = screen.getByRole("button", { name: /^Calendars/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("heading", { name: /^Today/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /Family/ }));
    await settle();
    expect(store.getSnapshot().calendars.find((calendar) => calendar.id === "family")?.visible).toBe(false);
    expect(screen.getByRole("heading", { name: /^Today/ })).toBeTruthy();
  });

  // Fault (Codex r9 P1 7): with a calendar hidden, Upcoming claimed there was nothing else this week.
  it("does not say nothing else is coming while a calendar is hidden", async () => {
    const { store } = await setup({ officeBridge: on, events: [] });
    act(() => { store.setCalendarVisible("family", false); });
    await settle();
    const upcomingSection = screen.getByRole("heading", { name: "Upcoming" }).closest("section")!;
    await waitFor(() => expect(within(upcomingSection).getByText(/Couldn.t check every calendar for the next days/)).toBeTruthy());
    expect(within(upcomingSection).queryByText("Nothing else this week.")).toBeNull();
  });

  // Fault: a failed read of the next days reads as an empty week.
  // Copy pass (visual-copy-office #1): an error says how to fix it, with a Retry that reads again.
  it("says it couldn't check the next days when that read fails, and Retry reads again", async () => {
    const { store } = await setup({ officeBridge: on, preferences: { view: "day" } });
    await settle();
    cleanup();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let fail = true;
    const read = vi.fn((start: string, end: string) => (fail ? Promise.reject(new Error("calendar unreadable")) : store.readEventRange(start, end)));
    render(<CalendarHome state={store.getSnapshot()} now={NOW} canCreate onView={() => undefined} onNew={() => undefined}
      onProposal={() => undefined} onDecline={async () => undefined} readEvents={read}
      declines={{ declining: [], limitReached: false, start: vi.fn(), undo: vi.fn() }} />);
    await settle();
    const upcomingSection = screen.getByRole("heading", { name: "Upcoming" }).closest("section")!;
    await waitFor(() => expect(within(upcomingSection).getByText("Couldn't check the next days.")).toBeTruthy());
    expect(within(upcomingSection).queryByText("Nothing else this week.")).toBeNull();
    const todaySection = screen.getByRole("heading", { name: /^Today/ }).closest("section")!;
    expect(within(todaySection).getByRole("alert").textContent).toContain("Couldn't load events.");
    fail = false;
    fireEvent.click(within(todaySection).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(within(upcomingSection).queryByText("Couldn't check the next days.")).toBeNull());
  });
});

describe("Calendar Ask a rabbit", () => {
  // Fault (Codex P1): with AI off for Calendar, Today still offered a request that cannot run.
  it("shows the AI access message instead of the request box when AI is not allowed", async () => {
    (window as unknown as { MatrixOS: unknown }).MatrixOS = { ai: { generate: async () => ({ text: "{}" }) }, capabilities: async () => ({ ai: false }) };
    await setup({ officeBridge: { ...on, ai: { generate: async () => ({ text: "{}" }) }, capabilities: async () => ({ ai: false }) } as never });
    const box = await screen.findByRole("region", { name: "Ask a rabbit" });
    await waitFor(() => expect(box.textContent).toMatch(/AI access is not turned on for Calendar|needs AI access/));
    expect(within(box).queryByRole("button", { name: /Draft it/ })).toBeNull();
    delete (window as unknown as { MatrixOS?: unknown }).MatrixOS;
  });

  // Fault: React StrictMode's double effect cancels the home's request, so it never runs.
  it("runs the home's request once under StrictMode", async () => {
    const prompts: string[] = [];
    (window as unknown as { MatrixOS: unknown }).MatrixOS = { ai: { generate: async ({ prompt }: { prompt: string }) => { prompts.push(prompt); return { text: "{}" }; } } };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await setup({ officeBridge: on, strict: true });
    const box = screen.getByRole("region", { name: "Ask a rabbit" });
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "Find an hour with Ana" } });
    fireEvent.click(within(box).getByRole("button", { name: /Draft it/ }));
    await waitFor(() => expect(prompts.filter((prompt) => prompt.includes("Find an hour with Ana"))).toHaveLength(1));
    delete (window as unknown as { MatrixOS?: unknown }).MatrixOS;
  });

  // Fault: the request is dropped, or the home stays over the grid.
  it("opens the Agent beside the week with the request", async () => {
    const prompts: string[] = [];
    (window as unknown as { MatrixOS: unknown }).MatrixOS = { ai: { generate: async ({ prompt }: { prompt: string }) => { prompts.push(prompt); return { text: "{}" }; } } };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await setup({ officeBridge: on });
    const box = screen.getByRole("region", { name: "Ask a rabbit" });
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "Find an hour with Ana" } });
    fireEvent.click(within(box).getByRole("button", { name: /Draft it/ }));
    expect(screen.getByRole("toolbar", { name: "Calendar" })).toBeTruthy();
    await waitFor(() => expect(prompts.some((prompt) => prompt.includes("Find an hour with Ana"))).toBe(true));
    // Fault: closing and reopening the Agent runs the home's request again.
    const asked = prompts.length;
    fireEvent.click(screen.getByRole("button", { name: "Agent", pressed: true }));
    fireEvent.click(screen.getByRole("button", { name: "Agent", pressed: false }));
    await settle();
    expect(prompts.length).toBe(asked);
    delete (window as unknown as { MatrixOS?: unknown }).MatrixOS;
  });
});

describe("Calendar H.5 empty state", () => {
  // Fault: a fresh owner sees an empty timeline that reads as a free day.
  it("shows Connect a calendar, opening Settings, when no account is connected", async () => {
    const openApp = vi.fn();
    await setup({ accounts: false, officeBridge: { ...on, openApp } as never });
    const card = screen.getByRole("region", { name: "Connect a calendar" });
    expect(within(card).getByText(/free-busy and proposals/)).toBeTruthy();
    expect(screen.queryByText("Now")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Connect a calendar" }));
    expect(openApp).toHaveBeenCalledWith("Settings", "settings://integrations?connect=google_calendar");
  });

  // Fault (Codex P0): no host routes the Settings link yet, so the card must name the way there itself.
  it("names the manual path to Settings › Connect Apps, also when the host refuses to open it", async () => {
    const openApp = vi.fn(() => { throw new Error("Invalid app launch"); });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await setup({ accounts: false, officeBridge: { ...on, openApp } as never });
    const card = screen.getByRole("region", { name: "Connect a calendar" });
    expect(within(card).getByText(/Settings › Connect Apps/)).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Connect a calendar" }));
    expect(within(card).getByText(/Settings › Connect Apps/)).toBeTruthy();
  });

  // Fault (Codex r10 P2): the card had no "or ask a rabbit to start one" (Figma H.5); a composer sat above it.
  it("opens the rabbit composer from the card, with no composer above it", async () => {
    (window as unknown as { MatrixOS: unknown }).MatrixOS = { ai: { generate: async () => ({ text: "{}" }) } };
    await setup({ accounts: false, officeBridge: on });
    const card = screen.getByRole("region", { name: "Connect a calendar" });
    expect(screen.queryByRole("region", { name: "Ask a rabbit" })).toBeNull();
    fireEvent.click(await within(card).findByRole("button", { name: "or ask a rabbit to start one" }));
    const input = within(screen.getByRole("region", { name: "Ask a rabbit" })).getByRole("textbox");
    expect(document.activeElement).toBe(input);
    delete (window as unknown as { MatrixOS?: unknown }).MatrixOS;
  });

  // Fault (Visual QA 5672e74416 P1): on a host with no calendar account the account listing fails, and
  // Today showed "Couldn't load events" instead of the H.5 Connect card.
  it("shows the Connect card with a Retry when the accounts could not be listed and none are known", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let fail = true;
    const provider = new FakeCalendarProvider([calendarInfo("work", { name: "Work", primary: true })]);
    const store = createCalendarStore({
      connect: async () => { if (fail) throw new Error("no calendar integration"); return [{ account: ACCOUNT, provider }]; },
      persistence: createMemoryPersistence({ preferences: { timeZone: "America/New_York" } }),
      now: () => NOW,
      log: () => undefined,
    });
    render(<CalendarApp store={store} now={() => NOW} officeBridge={on} />);
    await act(async () => { await store.init(); });
    const card = screen.getByRole("region", { name: "Connect a calendar" });
    expect(within(card).getByText("See today, free-busy and proposals across your accounts.")).toBeTruthy();
    expect(screen.getByText(/Couldn.t check your calendar accounts/)).toBeTruthy();
    expect(screen.queryByText(/Couldn.t load events/)).toBeNull();
    expect(screen.queryByText(/Couldn.t check the next days/)).toBeNull();
    fail = false;
    fireEvent.click(within(card).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: /^Today/ })).toBeTruthy());
    expect(screen.queryByRole("region", { name: "Connect a calendar" })).toBeNull();
  });
});

describe("Calendar keyboard shortcut sheet (X-4)", () => {
  // Fault: the calendar key map is not discoverable.
  it("opens with ? and lists the grid keys", async () => {
    await setup({ officeBridge: on });
    fireEvent.keyDown(document.body, { key: "?" });
    const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(sheet).getByText("New event")).toBeTruthy();
  });
});

describe("Expired agent proposals (CAL-2)", () => {
  const past = { id: "old", start: "2026-11-23T13:00:00Z", end: "2026-11-23T13:30:00Z", title: "Missed sync" };

  // Fault: a proposal whose start has passed can still be added from the grid.
  it("shows Expired on the grid and opens no composer with the flag on", async () => {
    const { store } = await setup({ officeBridge: on });
    act(() => { store.receiveProposals([past]); });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Open week view" }));
    const block = screen.getByRole("button", { name: /^Expired proposal .*Missed sync/ });
    expect(block.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(block);
    expect(screen.queryByRole("form", { name: /New event/ })).toBeNull();
  });

  // Fault: the flag off changes the shipped grid.
  it("keeps the shipped behaviour with the flag off", async () => {
    const { store } = await setup({ officeBridge: { features: { office_v2: false } } });
    act(() => { store.receiveProposals([past]); });
    await settle();
    expect(screen.queryByRole("button", { name: /^Expired proposal/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Suggested time .*Missed sync/ })).toBeTruthy();
  });
});

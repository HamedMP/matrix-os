// @vitest-environment jsdom
// Outcome: Studio Schedules (Figma 3e.1 empty, 3e.2 list, 3e.3 New schedule, 3e.4 runs) shows every
// schedule with when it runs, where, how the last run went and what's next; lets the person switch one
// off, find one, see recent runs and open them, and create a schedule from a template or from scratch.
// Faults detected: a row that drifts from the shared schedule model, a missing laptop warning, filters
// or search that hide the wrong rows, run rows that open the wrong thing, a failed run that doesn't
// stand out, an empty page without templates, a dialog that compiles the wrong cron or loses the draft,
// and a create that doesn't show up in the list.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createFixtureScheduleClient } from "../../../packages/ui/src/schedules/fixture-client.js";
import { SchedulesPage } from "../../../packages/ui/src/schedules/SchedulesPage.js";

// jsdom has no modal <dialog>; the shared Dialog drives showModal/close.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(cleanup);

const NOW = () => new Date("2026-12-09T09:02:30+01:00");
const TZ = "Europe/Berlin";

function renderPage(client = createFixtureScheduleClient("studio"), props: Partial<React.ComponentProps<typeof SchedulesPage>> = {}) {
  const onOpenRun = vi.fn();
  const onBack = vi.fn();
  render(<SchedulesPage client={client} now={NOW} timeZone={TZ} onBack={onBack} onOpenRun={onOpenRun} {...props} />);
  return { client, onOpenRun, onBack };
}

const rowFor = async (name: string) => (await screen.findByRole("row", { name: new RegExp(`^${name}`) }));

describe("Schedules list (3e.2)", () => {
  it("shows each schedule's target, timing, computer, last run and next run", async () => {
    const { onBack } = renderPage();
    expect(screen.getByRole("heading", { name: "Schedules" })).toBeInTheDocument();
    expect(await screen.findByText("5", { selector: ".st-page-count" })).toBeInTheDocument();
    const audit = await rowFor("Weekday repo audit");
    for (const text of ["matrix-os · claude", "Weekdays 09:00", "Main computer", "Today 09:00 · 3m", "Tomorrow 09:00"]) expect(within(audit).getByText(text)).toBeInTheDocument();
    const soak = await rowFor("Nightly soak test");
    expect(within(soak).getByText("Today 02:00 · exit 1")).toHaveAttribute("data-tone", "failed");
    expect(within(soak).getByText("Tonight 02:00")).toBeInTheDocument();
    expect(within(soak).getByText("kiki · shell")).toBeInTheDocument();
    const release = await rowFor("Release readiness");
    expect(within(release).getByText("Last Fri · 5m")).toBeInTheDocument();
    expect(within(release).getByText("Paused")).toBeInTheDocument();
    expect(within(release).getByRole("switch", { name: "Release readiness" })).toHaveAttribute("aria-checked", "false");
    expect(within(await rowFor("Inbox triage")).getByText("Today 08:30 · waiting")).toBeInTheDocument();
    expect(screen.getByText("This computer runs while awake. Move to cloud for 24/7.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to app" }));
    expect(onBack).toHaveBeenCalled();
  });

  it("switches a schedule off and keeps it off", async () => {
    const { client } = renderPage();
    const toggle = within(await rowFor("Morning brief")).getByRole("switch", { name: "Morning brief" });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await waitFor(async () => expect((await client.list()).items.find((s) => s.id === "morning-brief")!.enabled).toBe(false));
  });

  it("finds schedules by name and narrows them with Filters", async () => {
    renderPage();
    await rowFor("Weekday repo audit");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search schedules" }), { target: { value: "brief" } });
    expect(screen.getAllByRole("row").filter((r) => r.closest("tbody"))).toHaveLength(1);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search schedules" }), { target: { value: "" } });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Filters" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Last run failed" }));
    const rows = screen.getAllByRole("row").filter((r) => r.closest("tbody"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveAccessibleName(/^Nightly soak test/);
    expect(screen.getByRole("button", { name: "Filters" })).toHaveAttribute("data-active", "true");
  });
});

describe("Schedule runs (3e.4)", () => {
  it("lists recent runs, makes failures stand out, and opens the right thing", async () => {
    const { onOpenRun } = renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: "Runs" }));
    const running = await screen.findByRole("row", { name: /^Weekday repo audit Today 09:00/ });
    expect(within(running).getByText("running 2m")).toBeInTheDocument();
    expect(within(running).getByText("Running test suite (3/4)")).toBeInTheDocument();
    const soak = screen.getByRole("row", { name: /^Nightly soak test/ });
    expect(within(soak).getByText("4m 12s")).toBeInTheDocument();
    expect(within(soak).getByText("build-server")).toBeInTheDocument();
    expect(within(soak).getByText("Soak failed: 3 timeouts in attach. Logs kept 7 days.")).toHaveAttribute("data-tone", "failed");
    fireEvent.click(within(soak).getByRole("button", { name: "Open logs" }));
    expect(onOpenRun).toHaveBeenCalledWith(expect.objectContaining({ runId: "r-soak-today", open: "logs" }));
    expect(within(screen.getByRole("row", { name: /^Weekday repo audit Mon 09:00/ })).getByText("3m 02s")).toBeInTheDocument();
  });
});

describe("No schedules yet (3e.1) and New schedule (3e.3)", () => {
  it("offers templates on an empty page and fills the dialog from one", async () => {
    renderPage(createFixtureScheduleClient("empty"));
    expect(await screen.findByRole("heading", { name: "No schedules yet" })).toBeInTheDocument();
    expect(screen.getByText("Run prompts on a schedule, even offline.")).toBeInTheDocument();
    const templates = screen.getByRole("list", { name: "Start from a template" });
    expect(within(templates).getAllByRole("button")).toHaveLength(5);
    fireEvent.click(within(templates).getByRole("button", { name: /Release readiness/ }));
    const dialog = await screen.findByRole("dialog", { name: "New schedule" });
    expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveValue("Release readiness");
    expect(within(dialog).getByRole("textbox", { name: "What to do" })).toHaveValue("Summarise release risk from this week's merged PRs.");
    expect(within(dialog).getByRole("button", { name: "Friday" })).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).getByRole("button", { name: "Monday" })).toHaveAttribute("aria-pressed", "false");
    expect(within(dialog).getByLabelText("At")).toHaveValue("15:00");
  });

  it("creates a weekly schedule from scratch with the right cron and shows it in the list", async () => {
    const client = createFixtureScheduleClient("empty");
    const create = vi.spyOn(client, "create");
    renderPage(client);
    fireEvent.click(await screen.findByRole("button", { name: "Start from scratch" }));
    const dialog = await screen.findByRole("dialog", { name: "New schedule" });
    const createButton = within(dialog).getByRole("button", { name: "Create schedule" });
    expect(createButton).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), { target: { value: "Weekday repo audit" } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "What to do" }), { target: { value: "Check dependencies and list risky PRs." } });
    expect(within(dialog).getByRole("tab", { name: "Weekly" })).toHaveAttribute("aria-selected", "true");
    expect(within(dialog).getByText("Next: Thu, Fri, Mon 09:00 · runs offline")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Friday" }));
    expect(within(dialog).getByText("Next: Thu, Mon, Tue 09:00 · runs offline")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Friday" }));
    await act(async () => { fireEvent.click(createButton); });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      name: "Weekday repo audit", project: "matrix-os", computerId: "computer:primary", agent: "opus-5", notify: true,
      trigger: { kind: "cron", expr: "0 9 * * 1-5", tz: TZ },
    }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await rowFor("Weekday repo audit")).toBeInTheDocument();
  });

  it("runs a draft once without saving it, and keeps the dialog open", async () => {
    const client = createFixtureScheduleClient("studio");
    const runOnce = vi.spyOn(client, "runOnce");
    const create = vi.spyOn(client, "create");
    renderPage(client);
    fireEvent.click(await screen.findByRole("button", { name: "New schedule" }));
    const dialog = await screen.findByRole("dialog", { name: "New schedule" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), { target: { value: "Try it" } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "What to do" }), { target: { value: "Say hello." } });
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Run once now" })); });
    expect(runOnce).toHaveBeenCalledWith(expect.objectContaining({ name: "Try it", prompt: "Say hello." }));
    expect(create).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("status")).toHaveTextContent("Started on Main computer.");
  });
});

describe("capabilities of the live schedulers", () => {
  it("shows a read-only switch for schedules that can't pause, and hides actions the client can't do", async () => {
    const fixture = createFixtureScheduleClient("studio");
    const client = {
      ...fixture,
      runNow: undefined,
      runOnce: undefined,
      list: async () => ({ items: (await fixture.list()).items.map((s) => (s.id === "soak" ? { ...s, pausable: false } : s)) }),
      options: async () => ({ ...(await fixture.options()), projects: [] }),
    };
    renderPage(client);
    expect(within(await rowFor("Nightly soak test")).getByRole("switch", { name: "Nightly soak test" })).toBeDisabled();
    expect(within(await rowFor("Morning brief")).getByRole("switch", { name: "Morning brief" })).toBeEnabled();
    fireEvent.pointerDown(within(await rowFor("Morning brief")).getByRole("button", { name: "More actions for Morning brief" }), { button: 0, ctrlKey: false });
    expect(await screen.findByRole("menuitem", { name: "Show runs" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Run now" })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "New schedule" }));
    const dialog = await screen.findByRole("dialog", { name: "New schedule" });
    expect(within(dialog).queryByRole("button", { name: "Run once now" })).toBeNull();
    expect(within(dialog).queryByText("Project")).toBeNull();
  });
});

describe("empty runs (3e.4)", () => {
  it("says there are no runs yet instead of showing a blank table", async () => {
    const fixture = createFixtureScheduleClient("studio");
    renderPage({ ...fixture, runs: async () => ({ items: [] }) });
    fireEvent.click(await screen.findByRole("tab", { name: "Runs" }));
    expect(await screen.findByText("No runs yet. Runs show here after a schedule fires.")).toBeInTheDocument();
  });
});

describe("the At field (3e.3)", () => {
  it("is the Studio text input, takes 24-hour time, and blocks Create until it is valid", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "New schedule" }));
    const dialog = await screen.findByRole("dialog", { name: "New schedule" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), { target: { value: "Evening check" } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "What to do" }), { target: { value: "Check the build." } });
    const at = within(dialog).getByRole("textbox", { name: "At" });
    expect(at).toHaveAttribute("type", "text");
    fireEvent.change(at, { target: { value: "18:30" } });
    expect(within(dialog).getByText("Next: Wed, Thu, Fri 18:30 · runs offline")).toBeInTheDocument();
    fireEvent.change(at, { target: { value: "25:00" } });
    expect(at).toHaveAttribute("aria-invalid", "true");
    expect(within(dialog).getByText("Use 24-hour time, like 09:00.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Create schedule" })).toBeDisabled();
    fireEvent.change(at, { target: { value: "7:05" } });
    expect(at).not.toHaveAttribute("aria-invalid", "true");
    expect(within(dialog).getByText("Next: Thu, Fri, Mon 07:05 · runs offline")).toBeInTheDocument();
  });
});


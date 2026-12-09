// @vitest-environment jsdom
// Outcome: Simple mode (spec 2799, Figma 52: 31.1 Home, 31.2 Automations, 31.4 A result) shows a
// non-technical person what needs their OK, what runs for them and what got done, from one sidebar.
// Faults detected: the wrong greeting for the hour, counts or cards that drift from the data, a
// suggestion that doesn't reach the composer, an automation switch that loses the person's choice on
// a conflict, a chart that highlights the wrong bar, and nav rows that don't report the current page.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScheduleConflictError } from "@matrix-os/contracts/schedules";
import { createFixtureScheduleClient } from "../../../packages/ui/src/schedules/fixture-client.js";
import {
  createFixtureSimpleModeClient, greetingFor, SimpleAutomations, SimpleHome, SimpleResultView, SimpleSidebar,
} from "../../../packages/ui/src/simple-mode/index.js";

afterEach(cleanup);

describe("Simple mode sidebar (31.1 left)", () => {
  it("shows the organization, the six destinations and live counts, and marks the open page", async () => {
    const onOpen = vi.fn();
    render(<SimpleSidebar client={createFixtureSimpleModeClient()} active="home" onOpen={onOpen} />);
    expect(await screen.findByText("Acme Studio")).toBeInTheDocument();
    expect(screen.getByText("Operations · Priya Shah")).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Simple mode" });
    expect(within(nav).getAllByRole("button").map((b) => b.textContent)).toEqual(["Home", "Tasks", "Automations", "Approvals3", "Results", "Apps"]);
    expect(within(nav).getByRole("button", { name: /^Home/ })).toHaveAttribute("aria-current", "page");
    fireEvent.click(within(nav).getByRole("button", { name: /^Automations/ }));
    expect(onOpen).toHaveBeenCalledWith("automations");
  });
});

describe("Simple Home (31.1)", () => {
  it("greets by the time of day", () => {
    expect(greetingFor(new Date("2026-12-09T08:00:00"))).toBe("Good morning");
    expect(greetingFor(new Date("2026-12-09T13:00:00"))).toBe("Good afternoon");
    expect(greetingFor(new Date("2026-12-09T19:00:00"))).toBe("Good evening");
  });

  it("renders the summary, suggestions into the composer, and the three cards from the data", async () => {
    const onSuggest = vi.fn();
    const onReview = vi.fn();
    render(<SimpleHome client={createFixtureSimpleModeClient()} now={() => new Date("2026-12-09T08:00:00")}
      composer={<div data-testid="composer" />} onSuggest={onSuggest} onReview={onReview} />);
    expect(await screen.findByRole("heading", { name: "Good morning, Priya" })).toBeInTheDocument();
    expect(screen.getByText("3 need approval · 14 done yesterday.")).toBeInTheDocument();
    expect(screen.getByTestId("composer")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Chase unpaid invoices over 30 days" }));
    expect(onSuggest).toHaveBeenCalledWith("Chase unpaid invoices over 30 days");

    const ok = screen.getByRole("region", { name: "Needs your OK" });
    const reviews = within(ok).getAllByRole("button", { name: /^Review/ });
    expect(reviews).toHaveLength(2);
    expect(reviews[0]).toHaveAttribute("data-variant", "primary");
    expect(reviews[1]).toHaveAttribute("data-variant", "outline");
    fireEvent.click(reviews[0]!);
    expect(onReview).toHaveBeenCalledWith("refund-8812");

    const running = screen.getByRole("region", { name: "Running for you" });
    expect(within(running).getByText("Running")).toHaveAttribute("data-tone", "working");
    expect(within(running).getByText("Scheduled")).toHaveAttribute("data-tone", "info");
    const done = screen.getByRole("region", { name: "Done today" });
    expect(within(done).getByText("Saved about 1.5 hours")).toBeInTheDocument();
    expect(within(done).getByText("Saved about 2 hours")).toBeInTheDocument();
    expect(within(done).getAllByText("Done")).toHaveLength(2);
  });

  it("says a card is empty in one line instead of showing nothing", async () => {
    const client = createFixtureSimpleModeClient();
    const home = await client.home();
    render(<SimpleHome client={{ ...client, home: async () => ({ ...home, needsYourOk: [], running: [], doneToday: [] }) }}
      now={() => new Date("2026-12-09T08:00:00")} composer={null} onSuggest={() => undefined} onReview={() => undefined} />);
    expect(await screen.findByText("Nothing needs your OK.")).toBeInTheDocument();
    expect(screen.getByText("Nothing running right now.")).toBeInTheDocument();
    expect(screen.getByText("Nothing done yet today.")).toBeInTheDocument();
  });
});

describe("Simple Automations (31.2) on the shared schedule model", () => {
  it("lists schedules in plain words with runs, hours saved and a switch that saves", async () => {
    const client = createFixtureScheduleClient("simple");
    render(<SimpleAutomations client={client} onNew={() => undefined} onDescribe={() => undefined} />);
    const row = (await screen.findByText("Chase unpaid invoices")).closest("li")!;
    expect(within(row).getByText("Every Friday at 09:00 · drafts for your OK")).toBeInTheDocument();
    expect(within(screen.getByText("Weekly sales summary to #sales").closest("li")!).getByText("Every Monday at 09:30")).toBeInTheDocument();
    expect(within(row).getByText("12 runs")).toBeInTheDocument();
    expect(within(row).getByText("1 h saved / week")).toHaveAttribute("data-tone", "neutral");
    const toggle = within(row).getByRole("switch", { name: "Chase unpaid invoices" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await waitFor(async () => expect((await client.list()).items.find((a) => a.id === "chase-unpaid")!.enabled).toBe(true));
    expect(within(row).getByText("1 h saved / week")).toHaveAttribute("data-tone", "done");
  });

  it("keeps the person's choice visible when someone else changed the automation first", async () => {
    const client = createFixtureScheduleClient("simple");
    const theirs = { ...(await client.list()).items.find((a) => a.id === "chase-unpaid")!, enabled: false, revision: 7 };
    const conflicting = { ...client, setEnabled: async () => { throw new ScheduleConflictError(theirs); } };
    render(<SimpleAutomations client={conflicting} onNew={() => undefined} onDescribe={() => undefined} />);
    const row = (await screen.findByText("Chase unpaid invoices")).closest("li")!;
    fireEvent.click(within(row).getByRole("switch", { name: "Chase unpaid invoices" }));
    expect(await within(row).findByRole("button", { name: "Keep mine" })).toBeInTheDocument();
    expect(within(row).getByRole("switch", { name: "Chase unpaid invoices" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(row).getByRole("button", { name: "Their change" }));
    expect(within(row).getByRole("switch", { name: "Chase unpaid invoices" })).toHaveAttribute("aria-checked", "false");
  });

  it("starts a described rule from the input", async () => {
    const onDescribe = vi.fn();
    render(<SimpleAutomations client={createFixtureScheduleClient("simple")} onNew={() => undefined} onDescribe={onDescribe} />);
    const input = await screen.findByRole("textbox", { name: "Describe a rule" });
    fireEvent.change(input, { target: { value: "Auto-approve refunds under $50" } });
    fireEvent.submit(input.closest("form")!);
    expect(onDescribe).toHaveBeenCalledWith("Auto-approve refunds under $50");
  });
});

describe("Simple result (31.4)", () => {
  it("shows the summary, a labelled chart with the best day highlighted, and the sources", async () => {
    render(<SimpleResultView client={createFixtureSimpleModeClient()} resultId="weekly-sales" onShare={() => undefined} onFollowUp={() => undefined} />);
    expect(await screen.findByRole("heading", { name: /Weekly sales summary/ })).toBeInTheDocument();
    expect(screen.getByText("Done")).toHaveAttribute("data-tone", "done");
    const chart = screen.getByRole("img", { name: /Mon \$12k.*Fri \$24k/ });
    const bars = chart.querySelectorAll("[data-bar]");
    expect(bars).toHaveLength(5);
    expect(chart.querySelector("[data-best]")?.getAttribute("data-bar")).toBe("Fri");
    expect(screen.getByText("CRM deals · 214 rows")).toBeInTheDocument();
    expect(screen.getByText("Targets sheet")).toBeInTheDocument();
  });
});

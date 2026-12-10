// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AcademyApp, createAcademyFixtureClient, createAcademyOrgFixtureClient, createAcademyWorkshopFixtureClient, teamOverviewCsv,
} from "../../../packages/ui/src/academy/index.js";
import { FIXTURE_TEAM } from "../../../packages/ui/src/academy/fixture-data.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(cleanup);
beforeAll(() => {
  // jsdom has no modal dialog support.
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.open = false; };
});

function team(options: { enabled?: boolean; workshops?: boolean; org?: ReturnType<typeof createAcademyOrgFixtureClient> } = {}) {
  const org = options.org ?? createAcademyOrgFixtureClient({ now, enabled: options.enabled });
  render(<AcademyApp client={createAcademyFixtureClient({ now })} orgClient={org} orgId="org-1" computerId="local" initialTab="team"
    workshopClient={options.workshops ? createAcademyWorkshopFixtureClient({ now }) : null} now={now} />);
  return org;
}

describe("Team overview (86.9)", () => {
  it("shows aggregate tiles, role gaps and teams", async () => {
    team();
    const view = await screen.findByTestId("academy-team");
    expect(screen.getByText("Acme · 214 people")).toBeTruthy();
    expect(within(view).getByText("Aggregate team view (5+ members).")).toBeTruthy();
    expect(within(view).getByText("64%")).toBeTruthy();
    expect(within(view).getByText("138 of 214")).toBeTruthy();
    expect(within(view).getByText("41 assigned · 55 self-picked")).toBeTruthy();
    expect(within(view).getAllByTestId("role-gap")).toHaveLength(4);
    expect(within(view).getByText("61% never tried")).toBeTruthy();
    expect(within(view).getByText("14 of 18")).toBeTruthy();
  });

  // Fault: a team under 5 people shown with numbers, which identifies individuals.
  it("hides every number for groups under 5", async () => {
    team();
    const view = await screen.findByTestId("academy-team");
    const legal = within(view).getByText("Legal").closest("tr")!;
    expect(within(legal).getByText("Hidden (<5 people)")).toBeTruthy();
    expect(within(legal).queryByText(/%/)).toBeNull();
    expect(within(legal).queryByRole("progressbar")).toBeNull();
  });

  it("exports aggregate rows as CSV with hidden cells empty and formulas neutralized", () => {
    const csv = teamOverviewCsv({ ...FIXTURE_TEAM, rows: [...FIXTURE_TEAM.rows, { ...FIXTURE_TEAM.rows[0]!, groupId: "x", name: "=HYPERLINK(1)" }] });
    const lines = csv.split("\n");
    expect(lines[0]).toBe("\"Team\",\"People\",\"Adoption %\",\"Active weekly\",\"Top gap\",\"Never tried %\",\"Recommended track\"");
    expect(lines.find((line) => line.startsWith("\"Legal\""))).toBe("\"Legal\",\"3\",\"\",\"\",\"\",\"\",\"\"");
    expect(lines.at(-1)!.startsWith("\"'=HYPERLINK(1)\"")).toBe(true);
  });
});

describe("Assign a track (86.10)", () => {
  it("preselects the role from its card, adds a team and assigns to the combined count", async () => {
    const org = createAcademyOrgFixtureClient({ now });
    const create = vi.spyOn(org.assignments, "create");
    const overview = vi.spyOn(org, "overview");
    team({ org });
    await screen.findByTestId("academy-team");
    fireEvent.click(screen.getByRole("button", { name: "Assign Agentic coding to Engineers" }));
    const dialog = await screen.findByTestId("assign-dialog");
    expect(screen.getByRole("button", { name: "Assign (64)" })).toBeTruthy();
    expect(within(dialog).getByText("Profiles, history, transcripts, attempts, quiz answers.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Team: Data · 11" }));
    expect(screen.getByText("75 people · included")).toBeTruthy();
    // Groups under 5 cannot be targeted.
    expect(within(dialog).queryByRole("button", { name: /Team: Legal/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Assign (75)" }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      orgId: "org-1", trackId: "agentic-coding", targets: [{ kind: "role", role: "engineers" }, { kind: "group", groupId: "data" }], note: "",
    })));
    expect(await screen.findByText("Assigned to 75 people.")).toBeTruthy();
    await waitFor(() => expect(overview).toHaveBeenCalledTimes(2));
  });
});

describe("Assigned progress and ROI (86.11)", () => {
  it("lists people on assigned tracks with status and certificates, ROI and a rabbit nudge", async () => {
    team();
    await screen.findByTestId("academy-team");
    fireEvent.click(screen.getByRole("tab", { name: "Assigned" }));
    const card = await screen.findByTestId("assignment");
    expect(within(card).getByText("Finished Dec 6")).toBeTruthy();
    expect(within(card).getAllByText("Certificate")).toHaveLength(2);
    expect(within(card).getByText("21 finished")).toBeTruthy();
    const roi = screen.getByTestId("academy-roi");
    expect(within(roi).getByText("ROI · 21 finishers (before/after)")).toBeTruthy();
    expect(within(roi).getByText("$38 → $34")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Nudge 23 via rabbit" }));
    expect(await within(card).findByText("Nudged 23 via rabbit")).toBeTruthy();
  });
});

describe("Teams not enabled (86.12)", () => {
  it("explains Academy for teams with Contact us", async () => {
    team({ enabled: false });
    const off = await screen.findByTestId("academy-team-off");
    expect(within(off).getByText("Academy for teams is off for this organization.")).toBeTruthy();
    expect(within(off).getByText("Pricing: Contact us")).toBeTruthy();
    expect(within(off).getByRole("link", { name: "Contact us" }).getAttribute("href")).toBe("https://matrix-os.com/academy/teams#contact");
    expect(within(off).getByText("Visible to org admins only.")).toBeTruthy();
  });
});

describe("Education plan (86.15)", () => {
  it("shows the weeks, milestones and reporting under the plan's name", async () => {
    team();
    await screen.findByTestId("academy-team");
    fireEvent.click(screen.getByRole("tab", { name: "Plans" }));
    const plan = await screen.findByTestId("academy-plan");
    expect(screen.getByRole("heading", { name: "Acme AI Academy" })).toBeTruthy();
    expect(screen.getByText("6 weeks · 86 people")).toBeTruthy();
    expect(within(plan).getAllByText(/^Week \d$/)).toHaveLength(6);
    expect(within(plan).getByText("Milestone: first agent shipped")).toBeTruthy();
    expect(within(plan).getByText("Profiles, histories, quiz answers")).toBeTruthy();
    expect(within(plan).getByText("61 of 86 people")).toBeTruthy();
  });
});

describe("Workshop console (86.13, 86.16)", () => {
  it("shows seats, stuck seats, the leaderboard in points and who needs you", async () => {
    team({ workshops: true });
    await screen.findByTestId("academy-team");
    // Team › Workshops jumps to the Workshops tab.
    fireEvent.click(within(screen.getByRole("tablist", { name: "Team" })).getByRole("tab", { name: "Workshops" }));
    const console = await screen.findByTestId("workshop-console");
    expect(screen.getByRole("heading", { name: "Agentic coding · Live" })).toBeTruthy();
    expect(within(console).getAllByRole("listitem", { name: /^Seat / })).toHaveLength(12);
    expect(within(console).getByText("Ex. 3/6 · 12m left")).toBeTruthy();
    const amira = within(console).getByRole("listitem", { name: "Seat 5 · Amira" });
    expect(amira.getAttribute("data-state")).toBe("stuck");
    expect(within(amira).getByText("Hand up · 2m")).toBeTruthy();
    const board = screen.getByRole("list", { name: "Leaderboard" });
    expect(within(board).getByText("quiet-otter")).toBeTruthy();
    expect(within(board).queryByText(/token|\$/i)).toBeNull();
    expect(screen.getByText("Needs you · 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pause all" }));
    expect(await screen.findByRole("button", { name: "Resume all" })).toBeTruthy();
  });
});

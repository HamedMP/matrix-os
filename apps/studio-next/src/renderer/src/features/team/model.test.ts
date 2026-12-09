import { describe, expect, it } from "vitest";
import type { ActivityInboxItem } from "@matrix-os/contracts/agents-orchestration";
import type { RabbitSummary } from "@matrix-os/contracts/rabbits";
import {
  analyticsTiles, defaultGroups, EMPTY_TEAM, employeesFromRabbits, inboxRow, inboxTabs, matchesSearch,
  parseEmails, peopleFromRoster, runLine, teamSubtitle,
} from "./model";

// Team screens draw only what these mappings produce: a wrong mapping shows the wrong person,
// hides an AI employee, or puts a "Needs you" pill on an item that needs nothing.

const rabbit = (over: Partial<RabbitSummary>): RabbitSummary => ({
  rabbitId: "bot_nova", handle: "nova", name: "Nova", career: "Support", role: "Support engineer",
  workIdentity: { email: "nova@acme.matrix.email", slack: "@nova" }, employee: true, isMatrixRabbit: false, scope: "org",
  look: { colour: "cream", ears: "up", eyes: "pill", accessory: "none" } as RabbitSummary["look"],
  status: { state: "working", asOf: "2026-12-09T10:00:00.000Z" },
  home: { computerId: "nova-vm", label: "nova-vm", kind: "matrix", dedicated: true },
  today: { kind: "unknown" }, revision: 1, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-09T00:00:00.000Z",
  ...over,
});

const item = (over: Partial<ActivityInboxItem>): ActivityInboxItem => ({
  id: "6f1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c", source: "coding_agent", sourceRef: "pane:ux-pass", kind: "approval", state: "open",
  revision: 1, title: "Wants to push ux/settings", preview: "Policy asks before push.", harness: "codex", computerId: "primary",
  target: { kind: "terminal", workspaceId: "matrix-os", tabId: "ux-pass" },
  actions: [{ type: "approve", label: "Approve push" }, { type: "open", label: "Show diff" }], suggestedReplies: [],
  readAt: null, readDevice: null, snoozedUntil: null, createdAt: "2026-12-09T10:00:00Z", updatedAt: "2026-12-09T10:00:00Z", seq: 3,
  ...over,
});

describe("team model", () => {
  it("lists only rabbits that are AI employees, with their computer and Slack mark", () => {
    const employees = employeesFromRabbits([rabbit({}), rabbit({ rabbitId: "bot_matrixrabbit", name: "The rabbit", employee: false })]);
    expect(employees.map((employee) => employee.name)).toEqual(["Nova"]);
    expect(employees[0]).toMatchObject({ title: "Support engineer", status: "working", computer: { name: "nova-vm", state: "connected" }, integrations: ["slack"] });
    expect(employees[0]!.identity).toBe("nova@acme.matrix.email · @nova in Slack");
  });

  it("marks an employee whose computer is gone as offline", () => {
    const [employee] = employeesFromRabbits([rabbit({ status: { state: "offline", asOf: "2026-12-09T10:00:00.000Z" } })]);
    expect(employee).toMatchObject({ status: "offline", computer: { state: "offline" }, line: "Computer offline" });
  });

  it("maps roster members to people with role or FDE titles", () => {
    const people = peopleFromRoster({
      organization: { organizationId: "org_1", name: "Acme", memberCount: 2, membershipEpoch: 1 }, viewerRole: "org:admin", observedAt: "2026-12-09T10:00:00.000Z",
      members: [
        { actorId: "user_a", displayName: "Yuhan", role: "org:admin" },
        { actorId: "user_b", displayName: "Kiki", role: "org:member", fde: { homeOrganizationName: "Finna" } },
      ],
    });
    expect(people.map((person) => `${person.name} ${person.title}`)).toEqual(["Yuhan Admin", "Kiki FDE, Finna"]);
  });

  it("says Just you without an org and counts people and AI employees with one", () => {
    expect(teamSubtitle(EMPTY_TEAM)).toBe("Just you");
    const view = { ...EMPTY_TEAM, org: { id: "org_1", name: "Acme Studio", role: "org:admin" as const }, people: peopleFromRoster({
      organization: { organizationId: "org_1", name: "Acme", memberCount: 1, membershipEpoch: 1 }, viewerRole: "org:admin", observedAt: "2026-12-09T10:00:00.000Z",
      members: [{ actorId: "user_a", displayName: "Yuhan", role: "org:admin" }],
    }), employees: employeesFromRabbits([rabbit({}), rabbit({ rabbitId: "bot_rex", name: "Rex" })]) };
    expect(teamSubtitle(view)).toBe("Acme Studio · 1 person · 2 AI employees");
    expect(defaultGroups(view).map((group) => `${group.name}:${group.members.length}`)).toEqual(["People:1", "AI employees:2"]);
  });

  it("finds members by name or title, case-insensitively", () => {
    expect(matchesSearch("nov", "Nova", "Support")).toBe(true);
    expect(matchesSearch("SUPPORT", "Nova", "Support engineer")).toBe(true);
    expect(matchesSearch("zed", "Nova", "Support")).toBe(false);
    expect(matchesSearch("  ", "Nova")).toBe(true);
  });

  it("builds an inbox row with its context line, Needs you pill and the first action as primary", () => {
    const row = inboxRow(item({}), (id) => (id === "primary" ? "Main computer" : undefined));
    expect(row).toMatchObject({ lead: "agent", context: "ux-pass · codex · Main computer", pill: { label: "Needs you", tone: "needs-you" } });
    expect(row.buttons.map((button) => [button.label, button.primary])).toEqual([["Approve push", true], ["Show diff", false]]);
  });

  it("names a decision by its source, never by its raw id", () => {
    const row = inboxRow(item({ source: "decision", sourceRef: "ca91ab38-0d84-4789-9df8-b9eef95fb341", kind: "decision", harness: null, computerId: "studio-dev",
      target: { kind: "decision", decisionId: "ca91ab38-0d84-4789-9df8-b9eef95fb341" } }), () => "Main computer");
    expect(row.context).toBe("Question · Main computer");
    expect(row.pill?.label).toBe("Needs you");
  });

  it("gives info items no pill and leads computer items with a computer", () => {
    const row = inboxRow(item({ kind: "info", source: "computer", target: { kind: "computer", computerId: "kiki" }, harness: null, computerId: null }));
    expect(row.pill).toBeNull();
    expect(row.lead).toBe("computer");
  });

  it("labels inbox tabs with live counts", () => {
    expect(inboxTabs({ byFilter: { all: 6, agents: 3, rabbits: 2, computers: 1 } }).map((tab) => tab.label)).toEqual(["All · 6", "Agents · 3", "Rabbits · 2", "Computers · 1"]);
    expect(inboxTabs(null)[0]!.label).toBe("All · 0");
  });

  it("turns org usage into spend, requests and active people", () => {
    const tiles = analyticsTiles({
      organizationId: "org_1", month: "2026-12", totalCents: 320_400, requests: 4410, activePeople: 5, memberCount: 6,
      people: [], includesPersonalUse: true, observedAt: "2026-12-09T10:00:00.000Z",
    });
    expect(tiles.map((tile) => `${tile.label}=${tile.value}`)).toEqual(["AI spend=$3,204", "Requests=4,410", "Active people=5"]);
    expect(tiles[2]!.sub).toBe("of 6 members");
  });

  it("dates a run by clock time today and 'Yesterday' the day before", () => {
    const now = new Date("2026-12-09T12:00:00");
    const run = { taskId: "task_abcdefgh", tookMs: 1000, trigger: "schedule" as const, status: "completed" as const, pendingApproval: false };
    expect(runLine({ ...run, startedAt: new Date("2026-12-09T09:40:00").toISOString() }, now)).toEqual({ when: "09:40", text: "Finished on schedule" });
    expect(runLine({ ...run, startedAt: new Date("2026-12-08T09:40:00").toISOString() }, now).when).toBe("Yesterday");
  });

  it("splits pasted emails, drops repeats and reports the bad ones", () => {
    expect(parseEmails("ines@acme.com, theo@acme.com\nInes@acme.com; nope")).toEqual({ valid: ["ines@acme.com", "theo@acme.com"], invalid: ["nope"] });
    expect(parseEmails("  ")).toEqual({ valid: [], invalid: [] });
  });
});

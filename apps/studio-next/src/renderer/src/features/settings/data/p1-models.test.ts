import { DEFAULT_NOTIFICATION_PREFERENCES, NotificationPreferencesSchema } from "@matrix-os/contracts/notifications";
import { describe, expect, it } from "vitest";
import { runtimeParam } from "./api";
import { accessCaption, preapprovalSummary } from "./browser";
import { runCaption, sessionsCaption } from "./imports";
import { applyNotify, notifyView } from "./notify-model";
import { agentCoverage } from "./orchestration";
import { connectedServices, parseAgents } from "./prefs-api";
import { taskSourceRows } from "./task-sources";

const base = NotificationPreferencesSchema.parse(DEFAULT_NOTIFICATION_PREFERENCES);

describe("notifications (17.1) on the owner's preferences", () => {
  it("'An agent needs you' turns approvals and questions off together, and the PUT document stays valid", () => {
    const next = applyNotify(base, "needsYou", false);
    expect(next.events).toMatchObject({ approval: false, question: false, replyFinished: true });
    expect(NotificationPreferencesSchema.safeParse(next).success).toBe(true);
    expect(notifyView(next).needsYou).toBe(false);
  });

  it("reads needs-you as off when either approvals or questions are off", () => {
    expect(notifyView({ ...base, events: { ...base.events, question: false } }).needsYou).toBe(false);
  });

  it("phone off is mode never; on again returns to when-away with the idle delay in the caption", () => {
    const off = applyNotify(base, "phone", false);
    expect(off.phone.mode).toBe("never");
    const on = applyNotify(off, "phone", true);
    expect(on.phone.mode).toBe("when_away");
    expect(notifyView(on).phoneCaption).toBe("Push to phone after 3 min idle.");
  });

  it("never mutates the document it was given", () => {
    const frozen = structuredClone(base);
    applyNotify(frozen, "fails", false);
    expect(frozen).toEqual(base);
  });
});

describe("task sources (14.3)", () => {
  it("GitHub is ready from the computer's GitHub sign-in; others need Connect apps", () => {
    const rows = taskSourceRows({ githubReady: true, connected: new Set(), connectAppsUnavailable: false, hidden: {} });
    expect(rows.map((row) => [row.id, row.ready, `${row.stepsDone}/${row.steps.length}`])).toEqual([
      ["github", true, "2/2"], ["gitlab", false, "1/2"], ["linear", false, "1/2"], ["jira", false, "1/2"],
    ]);
  });

  it("a connected, hidden source keeps its connection and loses the 'show' step", () => {
    const [, , linear] = taskSourceRows({ githubReady: false, connected: new Set(["linear"]), connectAppsUnavailable: false, hidden: { linear: true } });
    expect(linear).toMatchObject({ ready: true, hidden: true, stepsDone: 1 });
  });

  it("says Connect apps is unreachable instead of claiming a tracker isn't connected", () => {
    const [, gitlab] = taskSourceRows({ githubReady: false, connected: new Set(), connectAppsUnavailable: true, hidden: {} });
    expect(gitlab!.steps[0]!.description).toMatch(/isn't reachable/);
  });

  it("reads connected services from any list shape and ignores inactive ones", () => {
    expect([...connectedServices({ connections: [{ id: "1", service: "Linear", status: "active" }, { id: "2", service: "jira", status: "revoked" }] })]).toEqual(["linear"]);
    expect([...connectedServices([{ id: "3", service: "gitlab" }])]).toEqual(["gitlab"]);
    expect(connectedServices(null).size).toBe(0);
  });
});

describe("orchestration coverage (13.1)", () => {
  it("counts computers that answered and marks a harness installed when any computer has it", () => {
    const result = agentCoverage([
      { status: "fulfilled", value: [{ id: "codex", displayName: "Codex", installed: false }, { id: "claude", displayName: "Claude", installed: true }] },
      { status: "rejected", reason: new Error("offline") },
      { status: "fulfilled", value: [{ id: "codex", displayName: "Codex", installed: true }] },
    ]);
    expect(result.computers).toBe(2);
    expect(result.harnesses).toEqual([{ id: "claude", name: "Claude", installed: true }, { id: "codex", name: "Codex", installed: true }]);
  });

  it("reads the gateway's agent list as served: null install state (Pi still checking) is not installed, never a parse failure", () => {
    expect(parseAgents({ agents: [
      { id: "pi", displayName: "Pi", installed: null, installState: null, version: null },
      { id: "opencode", displayName: "OpenCode", installed: true, version: "1.19.6", extra: 1 },
      { id: "codex", displayName: "Codex", installed: false, installState: "missing" },
    ] })).toEqual([
      { id: "pi", displayName: "Pi", installed: false }, { id: "opencode", displayName: "OpenCode", installed: true }, { id: "codex", displayName: "Codex", installed: false },
    ]);
  });

  it("fails rather than showing an empty success when no computer answered", () => {
    expect(() => agentCoverage([{ status: "rejected", reason: new Error("down") }])).toThrow();
  });
});

describe("browser agent access (84.16)", () => {
  it("captions a computer like Figma: plan, windows, queue, offline", () => {
    expect(accessCaption({ computerId: "c", state: "allowed", mode: "risky", windowsInUse: 2, windowCap: 2, revision: 1, computerKind: "Starter", queued: 1 })).toBe("Starter · 2/2 windows · 1 queued");
    expect(accessCaption({ computerId: "c", state: "denied", mode: "risky", windowsInUse: 0, windowCap: 1, revision: 1, online: false })).toBe("0/1 windows · offline");
  });

  it("summarises a routine's pre-approvals by action and site", () => {
    expect(preapprovalSummary({ rabbitId: "r", routineId: "w", rabbitName: "Pixel", routineName: "Weekly", items: [{ origin: "web.dev", actionClass: "submit" }, { origin: "vercel.com", actionClass: "download" }] }))
      .toBe("Submit forms on web.dev · Download from vercel.com");
  });
});

describe("agents & providers per computer (93.6)", () => {
  it("routes a second computer's provider calls by its runtime slot and refuses anything else", () => {
    expect(runtimeParam("primary")).toBe("");
    expect(runtimeParam("owned-9a7e0001")).toBe("&runtime=owned-9a7e0001");
    expect(() => runtimeParam("x&runtime=primary")).toThrow();
  });
});

describe("import chats (3g.7)", () => {
  it("names what a scan found, or where it looked", () => {
    expect(sessionsCaption({ source: "codex", label: "Codex", found: true, counts: { sessions: 1042 }, paths: ["~/.codex"] }, "~/.codex", true)).toBe("Found 1,042 sessions in ~/.codex");
    expect(sessionsCaption(undefined, "~/.claude", true)).toBe("None found in ~/.claude");
    expect(sessionsCaption(undefined, "~/.claude", false)).toBe("Looks in ~/.claude");
  });

  it("shows import progress as a percentage", () => {
    expect(runCaption({ id: "r", status: "running", items: [], progress: { done: 1842, total: 2192 }, revision: 2 })).toBe("Importing 84% · 1,842 / 2,192");
  });
});

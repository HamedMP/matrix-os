import {
  ScheduleConflictError, ScheduleListSchema, ScheduleOptionsSchema, ScheduleRunListSchema, ScheduleSchema, ScheduleTemplateListSchema,
  type Schedule, type ScheduleClient, type ScheduleRun,
} from "@matrix-os/contracts/schedules";

/**
 * swarm-stub: the schedule producers (WS-6 Rabbit routines, WS-4 run API via `rabbits.activity.*` and
 * `agents.nodes.list`; requests/ws4-to-ws12-schedule-run-source.md). Until they land, the dev build
 * serves the Figma content from here, validated through the shared schedule schemas:
 * - `simple`: Simple mode Automations (31.2)
 * - `studio`: Studio Schedules list (3e.2), runs (3e.4) and templates (3e.1)
 */
const main = { computerId: "computer:primary", label: "Main computer", kind: "matrix" as const, online: true, alwaysOn: true };
const buildServer = { computerId: "computer:build-server", label: "build-server", kind: "ssh" as const, online: true, alwaysOn: true };
const thisMac = { computerId: "computer:this-mac", label: "This Mac", kind: "local" as const, online: false, alwaysOn: false };
const OPTIONS = ScheduleOptionsSchema.parse({
  projects: ["matrix-os", "kiki", "Matrix"],
  computers: [main, buildServer, thisMac],
  agents: [
    { id: "opus-5", label: "Opus 5", detail: "High" },
    { id: "sonnet-5", label: "Sonnet 5", detail: "" },
    { id: "codex", label: "codex", detail: "" },
    { id: "shell", label: "shell", detail: "" },
  ],
});
const cron = (expr: string) => ({ kind: "cron" as const, expr, tz: "Europe/Berlin" });

function base(partial: Partial<Schedule> & Pick<Schedule, "id" | "name" | "trigger">): Schedule {
  return ScheduleSchema.parse({
    prompt: partial.name, condition: null, target: { kind: "agent", label: "claude", project: null }, runsOn: main,
    enabled: true, notify: true, revision: 1, lastRun: null, nextAt: null, runCount: 0, savedMinutesPerWeek: 0, ...partial,
  });
}

const SIMPLE: Schedule[] = [
  base({ id: "weekly-sales", name: "Weekly sales summary to #sales", trigger: cron("30 9 * * 1"), runCount: 52, savedMinutesPerWeek: 180, target: { kind: "rabbit", label: "Ledger", project: null } }),
  base({ id: "invoice-check", name: "Check invoices against purchase orders", trigger: { kind: "event", source: "email", description: "When an invoice arrives by email" }, runCount: 310, savedMinutesPerWeek: 360, target: { kind: "rabbit", label: "Ledger", project: null } }),
  base({ id: "refunds-under-50", name: "Answer refund requests under $50", trigger: { kind: "event", source: "email", description: "When a refund email arrives" }, condition: "asks you over $50", runCount: 128, savedMinutesPerWeek: 240, target: { kind: "rabbit", label: "Inbox triage", project: null } }),
  base({ id: "chase-unpaid", name: "Chase unpaid invoices", trigger: cron("0 9 * * 5"), condition: "drafts for your OK", enabled: false, runCount: 12, savedMinutesPerWeek: 60, target: { kind: "rabbit", label: "Ledger", project: null } }),
];

const run = (r: Omit<ScheduleRun, "exitCode" | "open"> & Partial<Pick<ScheduleRun, "exitCode" | "open">>): ScheduleRun => ({ exitCode: null, open: "chat", ...r });

const STUDIO_RUNS: ScheduleRun[] = [
  run({ runId: "r-audit-today", scheduleId: "repo-audit", scheduleName: "Weekday repo audit", startedAt: "2026-12-09T09:00:00+01:00", durationMs: null, status: "running", computer: main, summary: "Running test suite (3/4)" }),
  run({ runId: "r-soak-today", scheduleId: "soak", scheduleName: "Nightly soak test", startedAt: "2026-12-09T02:00:00+01:00", durationMs: 252_000, status: "failed", computer: buildServer, summary: "Soak failed: 3 timeouts in attach. Logs kept 7 days.", exitCode: 1, open: "logs" }),
  run({ runId: "r-brief-today", scheduleId: "morning-brief", scheduleName: "Morning brief", startedAt: "2026-12-09T07:30:00+01:00", durationMs: 40_000, status: "succeeded", computer: main, summary: "Sent to Telegram" }),
  run({ runId: "r-triage-today", scheduleId: "inbox-triage", scheduleName: "Inbox triage", startedAt: "2026-12-09T08:30:00+01:00", durationMs: 130_000, status: "waiting", computer: main, summary: "3 drafts waiting for approval" }),
  run({ runId: "r-audit-mon", scheduleId: "repo-audit", scheduleName: "Weekday repo audit", startedAt: "2026-12-07T09:00:00+01:00", durationMs: 182_000, status: "succeeded", computer: main, summary: "2 patch PRs opened · 1 risky PR flagged" }),
];

const last = (runId: string) => {
  const { scheduleName: _name, ...rest } = STUDIO_RUNS.find((r) => r.runId === runId)!;
  return rest;
};

const STUDIO: Schedule[] = [
  base({ id: "repo-audit", name: "Weekday repo audit", trigger: cron("0 9 * * 1-5"), target: { kind: "agent", label: "claude", project: "matrix-os" }, lastRun: { ...last("r-audit-today"), status: "succeeded", durationMs: 180_000, summary: "2 patch PRs opened" }, nextAt: "2026-12-10T09:00:00+01:00", runCount: 41 }),
  base({ id: "morning-brief", name: "Morning brief", trigger: cron("30 7 * * *"), target: { kind: "agent", label: "Sonnet 5", project: "Matrix" }, lastRun: last("r-brief-today"), nextAt: "2026-12-10T07:30:00+01:00", runCount: 63 }),
  base({ id: "soak", name: "Nightly soak test", trigger: cron("0 2 * * *"), target: { kind: "shell", label: "shell", project: "kiki" }, runsOn: buildServer, lastRun: last("r-soak-today"), nextAt: "2026-12-10T02:00:00+01:00", runCount: 120 }),
  base({ id: "release-readiness", name: "Release readiness", trigger: cron("0 15 * * 5"), target: { kind: "agent", label: "codex", project: "matrix-os" }, runsOn: thisMac, enabled: false, lastRun: { runId: "r-release-fri", scheduleId: "release-readiness", startedAt: "2026-12-04T15:00:00+01:00", durationMs: 300_000, status: "succeeded", computer: thisMac, summary: "No risky merges", exitCode: null, open: "chat" }, nextAt: null, runCount: 9 }),
  base({ id: "inbox-triage", name: "Inbox triage", trigger: cron("30 8 * * 1-5"), target: { kind: "rabbit", label: "Inbox triage", project: null }, lastRun: last("r-triage-today"), nextAt: "2026-12-10T08:30:00+01:00", runCount: 30 }),
];

const TEMPLATES = ScheduleTemplateListSchema.parse({ items: [
  { id: "t-repo-audit", category: "Repo health", name: "Weekday repo audit", summary: "Audit deps, tests, and PRs weekdays.", prompt: "Check dependencies for security updates, run the test suite, and list risky open PRs.", trigger: cron("0 9 * * 1-5") },
  { id: "t-release", category: "Release prep", name: "Release readiness", summary: "Summarise release risk from merged PRs every Friday.", prompt: "Summarise release risk from this week's merged PRs.", trigger: cron("0 15 * * 5") },
  { id: "t-change-review", category: "Recurring review", name: "Daily change review", summary: "Review yesterday's commits and tests.", prompt: "Review yesterday's commits and test results.", trigger: cron("0 9 * * *") },
  { id: "t-brief", category: "Personal", name: "Morning brief", summary: "Calendar, inbox, weather at 07:30.", prompt: "Brief me on my calendar, inbox and the weather.", trigger: cron("30 7 * * *") },
] });

export function createFixtureScheduleClient(dataset: "simple" | "studio" | "empty"): ScheduleClient {
  const seed = dataset === "simple" ? SIMPLE : dataset === "studio" ? STUDIO : [];
  const schedules = new Map<string, Schedule>(ScheduleListSchema.parse({ items: seed }).items.map((s) => [s.id, s]));
  const runs = ScheduleRunListSchema.parse({ items: dataset === "studio" ? STUDIO_RUNS : [] }).items;
  return {
    async list() { return ScheduleListSchema.parse({ items: [...schedules.values()] }); },
    async runs() { return ScheduleRunListSchema.parse({ items: runs }); },
    async templates() { return TEMPLATES; },
    async options() { return OPTIONS; },
    async setEnabled(id, body) {
      const current = schedules.get(id);
      if (!current) throw new Error("not_found");
      if (current.revision !== body.baseRevision) throw new ScheduleConflictError(current);
      const next = { ...current, enabled: body.enabled, revision: current.revision + 1 };
      schedules.set(id, next);
      return next;
    },
    async create(body) {
      const id = `s-${schedules.size + 1}`;
      const computer = OPTIONS.computers.find((c) => c.computerId === body.computerId) ?? main;
      const agent = OPTIONS.agents.find((a) => a.id === body.agent)?.label ?? body.agent;
      const created = base({ id, name: body.name, prompt: body.prompt, trigger: body.trigger, notify: body.notify,
        target: { kind: agent === "shell" ? "shell" : "agent", label: agent, project: body.project }, runsOn: computer });
      schedules.set(id, created);
      return created;
    },
    async runOnce(body) {
      const computer = OPTIONS.computers.find((c) => c.computerId === body.computerId) ?? main;
      return run({ runId: `r-draft-${Date.now().toString(36)}`, scheduleId: "draft", scheduleName: body.name, startedAt: new Date().toISOString(), durationMs: null, status: "running", computer, summary: "Starting" });
    },
    async runNow(id) {
      const schedule = schedules.get(id);
      if (!schedule) throw new Error("not_found");
      return run({ runId: `r-${id}-now`, scheduleId: id, scheduleName: schedule.name, startedAt: new Date().toISOString(), durationMs: null, status: "running", computer: schedule.runsOn, summary: "Starting" });
    },
  };
}

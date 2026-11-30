/**
 * A fuller sample factory for design review (`?ct-demo=1` in development, the
 * visual harness): a team with every status and a run in every stage.
 */
import type { FactoryEmployee, FactoryStageRun, LinkedAccountsResponse } from "@matrix-os/contracts/factory/client";
import { productScales } from "@matrix-os/brand/tokens";
import { fixtureEmployee, fixtureLinkedAccounts, fixtureLinkedPerson, fixtureMessage, fixtureRun, fixtureSeed, fixtureTime, fixtureUsage, type FixtureRunRecord } from "./fixture-data.js";

function stage(id: string, runId: string, kind: "implement" | "review" | "checks" | "ship", employee: FactoryEmployee | null, overrides: Partial<FactoryStageRun> = {}): FactoryStageRun {
  return {
    id, runId, stageId: kind, stageKind: kind, kind: "stage", attempt: 1, employeeId: employee?.id ?? null, roleId: kind === "review" ? "reviewer" : "engineer",
    roleVersion: 1, harness: "claude", model: null, accessSource: "own_login", status: "running", failureCode: null,
    usage: fixtureUsage({ inputTokens: 420_000, outputTokens: 38_000, costUsd: 1.12, costBasis: "api_equivalent" }), startedAt: fixtureTime(-20), finishedAt: null, ...overrides,
  };
}

function record(run: FixtureRunRecord["run"], stages: FactoryStageRun[], messages: FixtureRunRecord["messages"] = [], questions: FixtureRunRecord["questions"] = []): FixtureRunRecord {
  const threadId = `thr_demo${run.id.slice(4)}`;
  return {
    run, stages, questions, messages: messages.map((message) => ({ ...message, threadId })),
    thread: { id: threadId, kind: "run", runId: run.id, employeeId: null, chatId: `chat_demo${run.id.slice(4)}`, channels: ["chat", "slack"], createdAt: run.createdAt },
  };
}

export function fixtureDemoSeed(): { employees: FactoryEmployee[]; runs: FixtureRunRecord[] } {
  const base = fixtureSeed();
  const [ada, lin, rex] = base.employees as [FactoryEmployee, FactoryEmployee, FactoryEmployee];
  const busyRex: FactoryEmployee = {
    ...rex, status: "busy", currentStageRunId: "stg_demo39r", title: "Staff reviewer", signatureStyle: "name_title",
    bio: "Reads every diff twice. Insists on tests for every bug fix and on small, reviewable pull requests.",
    avatar: { kind: "uploaded", etag: DEMO_AVATAR_ETAG, slackReady: true },
  };
  const titledAda: FactoryEmployee = { ...ada, title: "Senior engineer", bio: "Builds features end to end, from the card to a merged pull request." };
  const titledLin: FactoryEmployee = { ...lin, signatureStyle: "name" };
  const kai = fixtureEmployee({
    id: "emp_fixturekai", name: "Kai", runtimeSlot: "factory-kai", accessSource: "matrix_ai", status: "busy", currentStageRunId: "stg_demo38c",
    title: "Release engineer", avatar: { kind: "uploaded", etag: DEMO_AVATAR_ETAG_PENDING, slackReady: false },
  });
  const noor = fixtureEmployee({ id: "emp_fixturenoor", name: "Noor", runtimeSlot: "factory-noor", status: "unreachable", roles: [{ roleId: "reviewer", roleVersion: 2 }] });
  const iris = fixtureEmployee({ id: "emp_fixtureiris", name: "Iris", runtimeSlot: "factory-iris", status: "ready", accessSource: "matrix_ai" });
  const [implementing, atShip, merged] = base.runs as [FixtureRunRecord, FixtureRunRecord, FixtureRunRecord];
  const shipStages = [
    stage("stg_demo37i", "run_fixture2", "implement", ada, { status: "finished", startedAt: fixtureTime(-118), finishedAt: fixtureTime(-80) }),
    stage("stg_demo37r", "run_fixture2", "review", rex, { status: "finished", startedAt: fixtureTime(-80), finishedAt: fixtureTime(-62) }),
    stage("stg_demo37c", "run_fixture2", "checks", null, { status: "finished", startedAt: fixtureTime(-62), finishedAt: fixtureTime(-35) }),
  ];
  const runs: FixtureRunRecord[] = [
    record(fixtureRun({ id: "run_demo44", taskId: "task_demo44", taskKey: "MOS-44", title: "Rename the factory settings section", status: "queued", currentStage: null, startedAt: null, source: "board" }), []),
    record(fixtureRun({ id: "run_demo45", taskId: "task_demo45", taskKey: "MOS-45", title: "Show cost basis in the run export", status: "queued", currentStage: null, startedAt: null, createdAt: fixtureTime(2) }), []),
    implementing,
    record(fixtureRun({ id: "run_demo39", taskId: "task_demo39", taskKey: "MOS-39", title: "Retry Slack delivery after a 429", currentStage: "review", prNumber: 3781, prUrl: "https://github.com/HamedMP/matrix-os/pull/3781", createdAt: fixtureTime(-95), startedAt: fixtureTime(-94) }), [
      stage("stg_demo39i", "run_demo39", "implement", lin, { status: "finished", startedAt: fixtureTime(-94), finishedAt: fixtureTime(-50) }),
      stage("stg_demo39r1", "run_demo39", "review", busyRex, { status: "finished", startedAt: fixtureTime(-50), finishedAt: fixtureTime(-38) }),
      stage("stg_demo39r", "run_demo39", "review", busyRex, { attempt: 2, startedAt: fixtureTime(-12) }),
    ], [
      fixtureMessage("thr_demo", 1, { author: `employee:${busyRex.id}`, authorName: null, channel: "chat", body: "Round 1: three findings. The retry loop has no upper bound; adding a test for the cap." }),
    ]),
    record(fixtureRun({ id: "run_demo38", taskId: "task_demo38", taskKey: "MOS-38", title: "Board filters keep their state on reload", status: "waiting_ci", currentStage: "checks", prNumber: 3779, prUrl: "https://github.com/HamedMP/matrix-os/pull/3779", createdAt: fixtureTime(-140), startedAt: fixtureTime(-139) }), [
      stage("stg_demo38i", "run_demo38", "implement", ada, { status: "finished", startedAt: fixtureTime(-139), finishedAt: fixtureTime(-90) }),
      stage("stg_demo38c", "run_demo38", "checks", kai, { startedAt: fixtureTime(-25) }),
    ]),
    { ...atShip, stages: shipStages, messages: [
      fixtureMessage(atShip.thread.id, 1, { author: "factory:matrix-os", authorName: null, channel: "chat", body: "All checks passed. Waiting for a person to merge #3770." }),
    ] },
    merged,
    record(fixtureRun({ id: "run_demo28", taskId: "task_demo28", taskKey: "MOS-28", title: "Mobile notification grouping", status: "done", currentStage: null, outcome: "merged_rework", prNumber: 3742, prState: "merged", createdAt: fixtureTime(-1400), finishedAt: fixtureTime(-1200), usage: fixtureUsage({ costUsd: 7.3, costBasis: "api_equivalent", inputTokens: 2_100_000 }) }), []),
    record(fixtureRun({ id: "run_demo27", taskId: "task_demo27", taskKey: "MOS-27", title: "Spike: OpenCode idle signal", status: "failed", currentStage: null, outcome: "failed", failureCode: "stalled", createdAt: fixtureTime(-1600), finishedAt: fixtureTime(-1500) }), []),
  ];
  return { employees: [titledAda, titledLin, busyRex, kai, noor, iris], runs };
}

/** Demo avatars stand in for uploaded images: the first is synced for Slack, the second is not yet. */
export const DEMO_AVATAR_ETAG = "d3a0a7a2c0ffee00d3a0a7a2c0ffee00";
export const DEMO_AVATAR_ETAG_PENDING = "0badc0de0badc0de0badc0de0badc0de";

/** A small portrait-like image for the demo's uploaded avatars, in brand hues. */
export function demoAvatarImage(etag: string): Blob {
  const [back, front] = etag === DEMO_AVATAR_ETAG
    ? [productScales.blue[300], productScales.blue[800]]
    : [productScales.gold[300], productScales.coral[800]];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${back}"/>`
    + `<circle cx="32" cy="26" r="12" fill="${front}"/><path d="M10 64c2-14 11-21 22-21s20 7 22 21z" fill="${front}"/></svg>`;
  return new Blob([svg], { type: "image/svg+xml" });
}

/** Linked accounts for design review: every Slack, Linear and GitHub status appears once. */
export function demoLinkedAccounts(role: "owner" | "member"): LinkedAccountsResponse {
  const base = fixtureLinkedAccounts(role);
  const owner = role === "owner";
  return {
    ...base,
    people: [
      ...base.people,
      fixtureLinkedPerson({ userId: "user_omid", name: "Omid", canEdit: owner, slack: { status: "unknown" }, linear: { status: "not_connected", displayName: null }, github: { status: "unknown", login: "omid-dev" } }),
    ],
  };
}

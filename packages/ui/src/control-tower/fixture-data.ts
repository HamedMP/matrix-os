/**
 * Sample factory data for the fixture client: the spec 2730 journey (factory
 * `matrix-os`, Ada and Lin as engineers, Rex as reviewer, MOS-41 in implement).
 */
import type {
  FactoryEmployee, FactoryFileSummary, LinkedAccountsResponse, LinkedPerson, FactoryQuestion, FactoryRun, FactoryStageRun, FactoryThread, FactoryThreadMessage,
  FileVersionSummary, UsageTotals,
} from "@matrix-os/contracts/factory/client";

const T0 = Date.UTC(2026, 10, 29, 9, 0, 0);
export const fixtureTime = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();

export function fixtureUsage(overrides: Partial<UsageTotals> = {}): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, costBasis: "unknown", ...overrides };
}

export function fixtureEmployee(overrides: Partial<FactoryEmployee> = {}): FactoryEmployee {
  return {
    id: "emp_fixture1", name: "Ada", runtimeSlot: "factory-ada", local: false, accessSource: "own_login", status: "ready",
    statusDetail: null, roles: [{ roleId: "engineer", roleVersion: 1 }], currentStageRunId: null, lastSeenAt: fixtureTime(0),
    createdAt: fixtureTime(-600), retiredAt: null, revision: 1, title: null, bio: null, signatureStyle: "name_role",
    avatar: { kind: "generated" }, ...overrides,
  };
}

export function fixtureLinkedPerson(overrides: Partial<LinkedPerson> & Pick<LinkedPerson, "userId" | "name">): LinkedPerson {
  return {
    role: "member", self: false, canEdit: false, slack: { status: "linked" }, linear: { status: "matched", displayName: overrides.name },
    github: { status: "writer", login: null }, ...overrides,
  };
}

/** The owner (Hamed) and two project members, covering every link status between them and the demo. */
export function fixtureLinkedAccounts(role: "owner" | "member" = "owner"): LinkedAccountsResponse {
  const owner = role === "owner";
  return {
    repos: ["HamedMP/matrix-os"],
    platformReachable: true,
    people: [
      fixtureLinkedPerson({
        userId: "user_hamed", name: "Hamed", role: "owner", self: owner, canEdit: owner,
        linear: { status: "matched", displayName: "Hamed" }, github: { status: "writer", login: "HamedMP" },
      }),
      fixtureLinkedPerson({
        userId: "user_nima", name: "Nima", self: !owner, canEdit: true, slack: { status: "not_linked" },
        linear: { status: "not_matched", displayName: null }, github: { status: "not_linked", login: null },
      }),
      fixtureLinkedPerson({
        userId: "user_sara", name: "Sara", canEdit: owner, linear: { status: "manual", displayName: "sara.k" },
        github: { status: "no_write", login: "sara-k" },
      }),
    ],
  };
}

export function fixtureRun(overrides: Partial<FactoryRun> = {}): FactoryRun {
  return {
    id: "run_fixture1", taskId: "task_fixture41", taskKey: "MOS-41", title: "Use the settings toggle", factoryId: "matrix-os", factoryVersion: 1,
    source: "linear", status: "running", currentStage: "implement", failureCode: null, branch: "factory/mos-41", prNumber: null, prUrl: null,
    prState: null, outcome: null, usage: fixtureUsage(), interventions: 0, createdAt: fixtureTime(0), startedAt: fixtureTime(1),
    prOpenedAt: null, finishedAt: null, mergedAt: null, revision: 1, ...overrides,
  };
}

const sha = (seed: string) => seed.repeat(64).slice(0, 64);

export function fixtureVersion(version: number, message: string, author = "user:hamed"): FileVersionSummary {
  return { version, sha: sha(String(version)), message, author, parentVersion: version > 1 ? version - 1 : null, createdAt: fixtureTime(-900 + version * 60) };
}

export function fixtureFile(overrides: Partial<FactoryFileSummary> & Pick<FactoryFileSummary, "kind" | "id" | "name">): FactoryFileSummary {
  return { version: 1, valid: true, issues: [], origin: "owner", updatedAt: fixtureTime(-300), ...overrides };
}

export interface FixtureRunRecord {
  run: FactoryRun;
  stages: FactoryStageRun[];
  thread: FactoryThread;
  messages: FactoryThreadMessage[];
  questions: FactoryQuestion[];
}

export const FIXTURE_FACTORY_CONTENT = `schema: matrix.factory/v1
id: matrix-os
name: Matrix OS
workflow: repo_pr
repo: HamedMP/matrix-os
stages:
  - id: implement
    role: engineer
    next: review
`;

/** A role file's content, as the shipped roles write it. */
export function fixtureRoleContent(id: string, name: string, description: string, harness = "claude", model = "default"): string {
  return `---\nschema: matrix.role/v1\nid: ${id}\nname: ${name}\ndescription: ${description}\nworkflow: repo_pr\nharness: ${harness}\nmodel: ${model}\n---\nInstructions.\n`;
}

export function fixtureSeed(): { employees: FactoryEmployee[]; runs: FixtureRunRecord[] } {
  const ada = fixtureEmployee({ id: "emp_fixtureada", name: "Ada", status: "busy", currentStageRunId: "stg_fixture41a" });
  const lin = fixtureEmployee({ id: "emp_fixturelin", name: "Lin", runtimeSlot: "factory-lin", status: "needs_login" });
  const rex = fixtureEmployee({ id: "emp_fixturerex", name: "Rex", runtimeSlot: "factory-rex", roles: [{ roleId: "reviewer", roleVersion: 1 }] });
  const usage = fixtureUsage({ inputTokens: 1_000_000, outputTokens: 100_000, costUsd: 2.4, costBasis: "api_equivalent" });
  const implementing: FixtureRunRecord = {
    run: fixtureRun({ usage, interventions: 1 }),
    stages: [{
      id: "stg_fixture41a", runId: "run_fixture1", stageId: "implement", stageKind: "implement", kind: "stage", attempt: 1,
      employeeId: ada.id, roleId: "engineer", roleVersion: 1, harness: "claude", model: null, accessSource: "own_login",
      status: "running", failureCode: null, usage, startedAt: fixtureTime(1), finishedAt: null,
    }],
    thread: { id: "thr_fixture41", kind: "run", runId: "run_fixture1", employeeId: null, chatId: "chat_fixture41", channels: ["chat", "slack", "linear"], createdAt: fixtureTime(0) },
    messages: [
      fixtureMessage("thr_fixture41", 1, { author: "user:hamed", authorName: "Hamed", channel: "slack", body: "use the existing settings toggle component" }),
      fixtureMessage("thr_fixture41", 2, { author: `employee:${ada.id}`, authorName: null, member: true, channel: "chat", body: "Switching to SettingsToggle; updating tests." }),
    ],
    questions: [],
  };
  const atShip: FixtureRunRecord = {
    run: fixtureRun({
      id: "run_fixture2", taskId: "task_fixture37", taskKey: "MOS-37", title: "Board filters", source: "board", status: "waiting_human",
      currentStage: "ship", prNumber: 3770, prUrl: "https://github.com/HamedMP/matrix-os/pull/3770", prState: "open", createdAt: fixtureTime(-120),
      prOpenedAt: fixtureTime(-60),
    }),
    stages: [],
    thread: { id: "thr_fixture37", kind: "run", runId: "run_fixture2", employeeId: null, chatId: "chat_fixture37", channels: ["chat"], createdAt: fixtureTime(-120) },
    messages: [],
    questions: [{
      id: "q_fixture37a", runId: "run_fixture2", stageRunId: null, kind: "approve", prompt: "Ready to merge?", options: [], status: "open",
      answer: null, answeredVia: null, answeredBy: null, createdAt: fixtureTime(-30), answeredAt: null, revision: 1,
    }],
  };
  const merged: FixtureRunRecord = {
    run: fixtureRun({
      id: "run_fixture3", taskId: "task_fixture30", taskKey: "MOS-30", title: "Owner Postgres tasks", source: "board", status: "done",
      currentStage: null, outcome: "merged_clean", prNumber: 3755, prState: "merged", createdAt: fixtureTime(-900), finishedAt: fixtureTime(-700),
      mergedAt: fixtureTime(-700), usage: fixtureUsage({ costUsd: 4.1, costBasis: "metered", inputTokens: 800_000 }),
    }),
    stages: [],
    thread: { id: "thr_fixture30", kind: "run", runId: "run_fixture3", employeeId: null, chatId: null, channels: ["chat"], createdAt: fixtureTime(-900) },
    messages: [],
    questions: [],
  };
  return { employees: [ada, lin, rex], runs: [implementing, atShip, merged] };
}

export function fixtureMessage(threadId: string, seq: number, overrides: Partial<FactoryThreadMessage> = {}): FactoryThreadMessage {
  return {
    id: `msg_${threadId.slice(4)}${String(seq).padStart(3, "0")}`, threadId, seq, author: "user:hamed", authorName: "Hamed", member: true,
    channel: "control_tower", body: "", command: null, questionId: null, agentDelivery: null, deliveries: {}, createdAt: fixtureTime(seq), ...overrides,
  };
}

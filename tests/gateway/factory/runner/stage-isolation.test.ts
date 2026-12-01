import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TerminalRef } from "@matrix-os/contracts";
import type { RelayThreadMessage, StageEventBody } from "@matrix-os/contracts/factory";
import { factoryTemplateName } from "../../../../packages/gateway/src/factory/runner/harness-commands.js";
import { createStageMessageQueue } from "../../../../packages/gateway/src/factory/runner/messages.js";
import { createActiveStages, runAgentStage, type AgentStageDeps } from "../../../../packages/gateway/src/factory/runner/stage-runtime.js";
import { TerminalAgentVerbError } from "../../../../packages/gateway/src/terminal-agent/verbs.js";

const REF: TerminalRef = { workspaceId: "w_main", tabId: "t_1" };
const message = (messageId: string): RelayThreadMessage => ({ messageId, authorName: "Hamed", channel: "slack", member: true, body: "use the toggle", at: "2026-11-29T10:00:00.000Z" });
let home = "";
afterEach(async () => { if (home) await rm(home, { recursive: true, force: true }); });

function fakeTerminal(start: AgentStageDeps["terminal"]["start"], send: AgentStageDeps["terminal"]["send"] = async () => undefined): AgentStageDeps["terminal"] {
  return { start, send, status: vi.fn(async () => "working" as const), screen: vi.fn(async () => String(Math.random())), interrupt: vi.fn(async () => undefined),
    terminate: vi.fn(async () => undefined), findStageTab: vi.fn(async () => undefined), callerStageRun: vi.fn(async () => null) };
}

function stage(stageRunId: string, terminal: AgentStageDeps["terminal"], extra: Partial<AgentStageDeps> = {}) {
  const active = createActiveStages();
  return { active, run: runAgentStage({
    homePath: home, stageRunId, stageId: "implement", roleId: "engineer", roleName: "Engineer", harness: "claude", model: null, mode: "interactive",
    accessSource: "own_login", cwd: home, stageDir: join(home, stageRunId), relativeStageDir: `.matrix/factory/${stageRunId}`, token: "a".repeat(64),
    output: "commits", budgets: { maxStageMinutes: 60, maxCostUsd: 5, maxTurns: 3, stallMinutes: 15 },
  }, { terminal, active, usage: null, emit: async () => undefined, onStarted: async () => false, log: () => undefined,
    monitorOptions: { pollMs: 5, sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }) }, ...extra }) };
}

describe("stage templates on a shared home", () => {
  // Fault detected: two local employees with one role shared factory-<role>.md, so a stage's tab could start with the other stage's run and folder.
  it("gives each concurrent stage of one role its own template and removes it once the tab started", async () => {
    home = await mkdtemp(join(tmpdir(), "factory-template-race-"));
    const seen = new Map<string, string>();
    const terminal = fakeTerminal(async (input) => {
      await new Promise((resolve) => { setImmediate(resolve); });
      seen.set(input.labels.factory_stage_run!, await readFile(join(home, "agents", "templates", `${input.template}.md`), "utf8"));
      return { ref: REF, firstMessageSent: true };
    });
    await Promise.all([stage("stg_racefirst0001", terminal).run, stage("stg_racesecond001", terminal).run]);
    expect(seen.get("stg_racefirst0001")).toContain("stg_racefirst0001");
    expect(seen.get("stg_racesecond001")).toContain("stg_racesecond001");
    expect(await readdir(join(home, "agents", "templates"))).toEqual([]);
    expect(factoryTemplateName("a".repeat(32), "stg_" + "Z_".repeat(20))).toMatch(/^[a-z0-9][a-z0-9_-]{0,63}$/);
  });
});

describe("messages a stage never typed", () => {
  // Fault detected: closing the queue at stage end dropped accepted messages silently, so they were never delivered.
  it("reports what is queued but never what is being typed", async () => {
    const queue = createStageMessageQueue({ terminal: { send: () => new Promise(() => undefined) }, ref: REF, log: () => undefined });
    queue.enqueue([message("msg_typing000001")]);
    void queue.drain();
    queue.enqueue([message("msg_waiting00001")]);
    expect(queue.close()).toEqual(["msg_waiting00001"]);
  });

  it("tells the coordinator which messages a refused stage never typed", async () => {
    home = await mkdtemp(join(tmpdir(), "factory-untyped-"));
    const events: StageEventBody[] = [];
    const terminal = fakeTerminal(async () => ({ ref: REF, firstMessageSent: true }), async () => { throw new TerminalAgentVerbError("blocked"); });
    let active: ReturnType<typeof createActiveStages> | null = null;
    const started = stage("stg_untyped000001", terminal, {
      emit: async (event) => { events.push(event); },
      onStarted: async () => {
        active!.current()!.queue.enqueue([message("msg_refused00001"), message("msg_refused00002")]);
        await active!.current()!.queue.drain();
        return false;
      },
    });
    active = started.active;
    await started.run;
    expect(events).toContainEqual({ kind: "messages_untyped", messageIds: ["msg_refused00001", "msg_refused00002"] });
  });
});

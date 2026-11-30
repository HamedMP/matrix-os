/**
 * Member routes (spec 2730 "Auth matrix"): runs, run detail, threads and
 * messages, commands, questions, metrics, new tasks and live events. The owner
 * and project members (spec 2689 project access) may call them; every run is
 * checked against the caller's projects, and an inaccessible run is not found.
 */
import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
  AnswerQuestionBodySchema, CreateFactoryTaskBodySchema, EmployeeParamsSchema, ListMessagesQuerySchema, ListRunsQuerySchema,
  MetricsQuerySchema, PostFactoryMessageBodySchema, QuestionParamsSchema, RunCommandBodySchema, RunParamsSchema, ThreadParamsSchema,
  FactoryError, parseFactoryCommand,
  type FactoryLiveEvent,
} from "@matrix-os/contracts/factory";
import type { RunRow, ThreadRow } from "../store/repository.js";
import {
  toFactoryQuestion, toFactoryRun, toFactoryRunEvent, toFactoryStageRun, toFactoryThread, toFactoryThreadMessage,
} from "../store/mappers.js";
import type { CoordinatorContext } from "./context.js";
import type { FactoryCommands } from "./commands.js";
import type { FactoryClaims } from "./claims.js";
import { commandReplayKey, createCommandReplay } from "./command-replay.js";
import { computeFactoryMetrics } from "./metrics.js";
import { orderedStageRuns } from "./run-ops.js";
import { body, caller, fail, limit, params, query } from "./routes-shared.js";
import type { FactoryAccessPort, FactoryCaller } from "./types.js";

export interface MemberRouteDeps {
  ctx: CoordinatorContext;
  access: FactoryAccessPort;
  commands: FactoryCommands;
  claims: FactoryClaims;
  status(): {
    localMode: boolean; integrations: { github: boolean; linear: boolean; slack: boolean }; localSetup: { githubToken: boolean } | null;
  };
  /** The platform's software-factory flag for the owner; null while unknown. Omitted (local test mode), always yes. */
  platformAccess?: () => Promise<boolean | null>;
}

const KEEPALIVE_MS = 25_000;
/** How often an open event stream rechecks the caller's project access. */
const ACCESS_RECHECK_MS = 5_000;

function sameProjects(a: readonly string[] | "all", b: readonly string[] | "all"): boolean {
  if (a === "all" || b === "all") return a === b;
  return a.length === b.length && a.every((id) => b.includes(id));
}

export function registerMemberRoutes(app: Hono, deps: MemberRouteDeps): void {
  const { ctx, access, commands } = deps;
  const commandReplay = createCommandReplay(ctx.now);

  async function canSee(c: Context, projectId: string): Promise<FactoryCaller> {
    const current = caller(c);
    const projects = await access.projectIds(current);
    if (projects !== "all" && !projects.includes(projectId)) fail("not_found", 404);
    return current;
  }

  async function runFor(c: Context): Promise<{ run: RunRow; who: FactoryCaller }> {
    const { runId } = params(c, RunParamsSchema);
    const run = await ctx.store.getRun(runId);
    if (!run) fail("not_found", 404);
    return { run, who: await canSee(c, run.project_id) };
  }

  /** A thread the caller may use: run threads by the run's project; an employee's direct thread only by the owner. */
  async function threadFor(c: Context, thread: ThreadRow | undefined): Promise<{ thread: ThreadRow; who: FactoryCaller }> {
    if (!thread) fail("not_found", 404);
    if (thread.kind === "run" && thread.run_id) {
      const run = await ctx.store.getRun(thread.run_id);
      if (!run) fail("not_found", 404);
      return { thread, who: await canSee(c, run.project_id) };
    }
    // Direct threads are not scoped to a project: members cannot read or post in them.
    const who = caller(c);
    if (!who.owner) fail("not_found", 404);
    return { thread, who };
  }

  async function postMessage(c: Context, thread: ThreadRow, who: FactoryCaller) {
    const input = await body(c, PostFactoryMessageBodySchema);
    // An answer must be for a question on this thread's run: access was checked for the thread, not the question.
    if (input.questionId) {
      const question = await ctx.store.getQuestion(input.questionId);
      if (!question || thread.kind !== "run" || !thread.run_id || question.run_id !== thread.run_id) fail("not_found", 404);
    }
    const sourceId = `ct:${who.userId}:${input.clientMessageId}`;
    if (ctx.threads.receiveMessage) {
      const received = await ctx.threads.receiveMessage({
        threadId: thread.id, channel: "control_tower", sourceId, author: who.actor, member: true, body: input.body,
        ...(input.questionId ? { questionId: input.questionId } : {}),
      });
      const stored = await ctx.store.getMessage(received.messageId);
      if (!stored) fail("internal_error", 500);
      return c.json({ message: toFactoryThreadMessage(stored), duplicate: received.duplicate });
    }
    const command = parseFactoryCommand(input.body);
    // An answer or a run command is an action: `control_tower: "pending"` marks it unfinished until it succeeds or is refused.
    const actionRunId = thread.run_id && (input.questionId || command) ? thread.run_id : null;
    const { message, duplicate } = await ctx.store.appendMessage({
      id: ctx.newId("msg"), threadId: thread.id, author: who.actor, member: true, channel: "control_tower", sourceId, body: input.body,
      command: command?.command ?? null, questionId: input.questionId ?? null, agentDelivery: command || input.questionId ? "handled" : "pending",
      ...(actionRunId ? { deliveries: { control_tower: "pending" as const } } : {}),
    });
    if (!duplicate) {
      const run = thread.run_id ? await ctx.store.getRun(thread.run_id) : undefined;
      ctx.events.publish({
        event: { type: "message.created", threadId: thread.id, messageId: message.id, seq: message.seq, at: ctx.now().toISOString() },
        projectId: run?.project_id ?? null,
      });
    }
    if (actionRunId) {
      // Under the run lock a retry of the same message waits for the first attempt, then acts only if it never finished.
      await ctx.runLock(actionRunId, async () => {
        const current = duplicate ? await ctx.store.getMessage(message.id) : message;
        if (current?.deliveries.control_tower !== "pending") return;
        const actor = { actor: who.actor, member: true, channel: "control_tower" as const };
        try {
          if (input.questionId) await commands.answerQuestion(input.questionId, input.body, actor);
          else if (command) await commands.applyCommand(actionRunId, command.command, actor);
        } catch (error) {
          // A refusal is final; a server failure leaves the action pending so a retry applies it.
          if (error instanceof FactoryError && error.status < 500) await ctx.store.setChannelDelivery(message.id, "control_tower", "delivered");
          throw error;
        }
        await ctx.store.setChannelDelivery(message.id, "control_tower", "delivered");
      });
    }
    return c.json({ message: toFactoryThreadMessage(message), duplicate });
  }

  app.get("/status", async (c) => {
    const who = caller(c);
    // Someone with no project here is not told the factory exists; Control Tower hides owner-only actions by `role`.
    if (!who.owner) {
      const projects = await access.projectIds(who);
      if (projects !== "all" && projects.length === 0) fail("forbidden", 403);
    }
    const status = deps.status();
    const enabled = deps.platformAccess ? await deps.platformAccess() : true;
    return c.json({
      available: enabled === true, code: enabled === true ? null : enabled === false ? "factory_not_enabled" : "factory_unavailable",
      role: who.owner ? "owner" : "member", localMode: status.localMode, integrations: status.integrations,
      localSetup: who.owner ? status.localSetup : null,
    });
  });

  app.get("/runs", async (c) => {
    const q = query(c, ListRunsQuerySchema);
    const projects = await access.projectIds(caller(c));
    const { rows, nextCursor } = await ctx.store.listRuns({
      ...(q.factoryId ? { factoryId: q.factoryId } : {}), ...(q.status ? { status: q.status } : {}),
      ...(q.active ? { active: q.active === "true" } : {}), ...(q.cursor ? { cursor: q.cursor } : {}), limit: q.limit,
      ...(projects === "all" ? {} : { projectIds: projects }),
    });
    return c.json({ runs: rows.map(toFactoryRun), nextCursor });
  });

  app.get("/runs/:runId", async (c) => {
    const { run } = await runFor(c);
    const stages = await orderedStageRuns(ctx, run.id);
    const thread = await ctx.store.threadForRun(run.id);
    const roleVersions = new Map<string, number>();
    for (const stage of stages) if (stage.role_id && stage.role_version) roleVersions.set(`${stage.role_id}@${stage.role_version}`, stage.role_version);
    return c.json({
      run: toFactoryRun(run), stages: stages.map(toFactoryStageRun), events: (await ctx.store.listRunEvents(run.id)).map(toFactoryRunEvent),
      thread: thread ? toFactoryThread(thread) : null, questions: (await ctx.store.listQuestions(run.id)).map(toFactoryQuestion),
      roleVersions: [...roleVersions.keys()].map((key) => ({ roleId: key.split("@")[0]!, version: roleVersions.get(key)! })).slice(0, 16),
    });
  });

  const listMessages = async (c: Context, thread: ThreadRow) => {
    const q = query(c, ListMessagesQuerySchema);
    const rows = await ctx.store.listMessages(thread.id, { afterSeq: q.afterSeq ?? 0, limit: q.limit });
    return c.json({ messages: rows.map(toFactoryThreadMessage), nextAfterSeq: rows.length === q.limit ? rows.at(-1)!.seq : null });
  };

  app.get("/runs/:runId/messages", async (c) => {
    const { run } = await runFor(c);
    const { thread } = await threadFor(c, await ctx.store.threadForRun(run.id));
    return listMessages(c, thread);
  });
  app.post("/runs/:runId/messages", limit(), async (c) => {
    const { run } = await runFor(c);
    const { thread, who } = await threadFor(c, await ctx.store.threadForRun(run.id));
    return postMessage(c, thread, who);
  });
  app.get("/threads/:threadId/messages", async (c) => {
    const { threadId } = params(c, ThreadParamsSchema);
    const { thread } = await threadFor(c, await ctx.store.getThread(threadId));
    return listMessages(c, thread);
  });
  app.post("/threads/:threadId/messages", limit(), async (c) => {
    const { threadId } = params(c, ThreadParamsSchema);
    const { thread, who } = await threadFor(c, await ctx.store.getThread(threadId));
    return postMessage(c, thread, who);
  });
  /** The owner's view of an employee's direct thread; reading never creates the thread. */
  async function ownedEmployee(c: Context): Promise<string> {
    const { employeeId } = params(c, EmployeeParamsSchema);
    const employee = await ctx.store.getEmployee(employeeId);
    if (!employee || employee.retired_at) fail("not_found", 404);
    // Check access before creating anything.
    if (!caller(c).owner) fail("not_found", 404);
    return employeeId;
  }
  app.get("/employees/:employeeId/messages", async (c) => {
    const thread = await ctx.store.threadForEmployee(await ownedEmployee(c));
    if (!thread) return c.json({ messages: [], nextAfterSeq: null });
    return listMessages(c, (await threadFor(c, thread)).thread);
  });
  app.post("/employees/:employeeId/messages", limit(), async (c) => {
    const employeeId = await ownedEmployee(c);
    const existing = await ctx.store.threadForEmployee(employeeId)
      ?? await ctx.store.createThread({ id: ctx.newId("thr"), kind: "employee", employeeId });
    const { thread, who } = await threadFor(c, existing);
    return postMessage(c, thread, who);
  });

  app.post("/runs/:runId/commands", limit(), async (c) => {
    const { run, who } = await runFor(c);
    const input = await body(c, RunCommandBodySchema);
    const key = commandReplayKey(who.userId, run.id, input.clientRequestId);
    // Under the run lock a duplicate waits for the first attempt, then replays its result instead of acting again.
    const outcome = await ctx.runLock(run.id, async () => {
      const seen = commandReplay.get(key);
      if (seen) return seen;
      try {
        const result = await commands.applyCommand(run.id, input.command, { actor: who.actor, member: true, channel: "control_tower" });
        const recorded = { ok: true as const, body: { run: toFactoryRun(result.run), reply: result.reply } };
        commandReplay.set(key, recorded);
        return recorded;
      } catch (error) {
        // A refused command replays its refusal; server failures stay retryable.
        if (error instanceof FactoryError && error.status < 500) commandReplay.set(key, { ok: false, code: error.code, status: error.status });
        throw error;
      }
    });
    if (!outcome.ok) fail(outcome.code, outcome.status);
    return c.json(outcome.body as Record<string, unknown>);
  });

  app.post("/questions/:questionId/answer", limit(), async (c) => {
    const { questionId } = params(c, QuestionParamsSchema);
    const question = await ctx.store.getQuestion(questionId);
    if (!question) fail("not_found", 404);
    const run = await ctx.store.getRun(question.run_id);
    if (!run) fail("not_found", 404);
    const who = await canSee(c, run.project_id);
    const input = await body(c, AnswerQuestionBodySchema);
    const answered = await commands.answerQuestion(questionId, input.answer, { actor: who.actor, member: true, channel: "control_tower" });
    return c.json({ question: toFactoryQuestion(answered) });
  });

  app.get("/metrics", async (c) => {
    const q = query(c, MetricsQuerySchema);
    const projects = await access.projectIds(caller(c));
    const since = new Date(ctx.now().getTime() - q.windowDays * 86_400_000);
    const rows = (await ctx.store.listFinishedRuns(since, q.factoryId))
      .filter((row) => projects === "all" || projects.includes(row.project_id));
    return c.json({ metrics: computeFactoryMetrics(rows, { windowDays: q.windowDays, factoryId: q.factoryId ?? null }) });
  });

  app.post("/tasks", limit(64 * 1024), async (c) => {
    const input = await body(c, CreateFactoryTaskBodySchema);
    const served = await ctx.registry.getFactory(input.factoryId);
    if (!served) fail("not_found", 404);
    const project = await ctx.board.resolveProject(served.definition.project);
    if (!project) fail("not_found", 404);
    await canSee(c, project.projectId);
    // Linear-only tasks need the Linear adapter to fetch the issue; it registers its own intake.
    if (!input.title || !ctx.board.createCard) fail("linear_unavailable", 503);
    const card = await ctx.board.createCard(project.projectId, {
      title: input.title, description: input.description ?? "", assignee: `factory:${served.id}`, clientRequestId: input.clientRequestId,
    });
    await deps.claims.claimCard(card.id, "control_tower");
    return c.json({ taskId: card.id }, 201);
  });

  app.get("/events", async (c) => {
    const who = caller(c);
    const projects = await access.projectIds(who);
    // Like /status: someone with no project here must not watch employee updates (they carry no project).
    if (!who.owner && projects !== "all" && projects.length === 0) fail("forbidden", 403);
    return streamSSE(c, async (stream) => {
      let closed = false;
      const subscription = ctx.events.subscribe({
        owner: who.owner, projectIds: projects,
        send: (event: FactoryLiveEvent) => { void stream.writeSSE({ event: event.type, data: JSON.stringify(event) }); },
        close: () => { closed = true; },
      });
      if (!subscription) return;
      stream.onAbort(() => { closed = true; subscription.dispose(); });
      for (let tick = 0; !closed && !stream.aborted; tick += 1) {
        if (tick % (KEEPALIVE_MS / ACCESS_RECHECK_MS) === 0) {
          await stream.writeSSE({ event: "ping", data: "{}" });
          subscription.touch();
        }
        await stream.sleep(ACCESS_RECHECK_MS);
        // Access is rechecked while the stream is open: a changed project list closes it, and the client reconnects with the new list.
        try {
          if (!sameProjects(projects, await access.projectIds(who))) break;
        } catch (error) {
          ctx.log("factory events access recheck failed; closing the stream", error);
          break;
        }
      }
      subscription.dispose();
    });
  });
}

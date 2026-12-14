import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { z } from "zod";
import { CodexAppServerRequestError, type CodexAppServerError } from "../codex/errors.ts";
import { makeCodexAppServerPatchedProtocol } from "../codex/protocol.ts";
import { makeChildStdio, makeStderrTail, makeTerminationError } from "../codex/stdio.ts";
import {
  failure,
  resetAt,
  type ProviderAdapter,
  type ProviderSession,
  type Terminal,
} from "../provider/ProviderAdapter.ts";
import {
  accumulateCodexTurnTokenUsage,
  completeCodexTurnTokenUsage,
  makeCodexTurnTokenUsageState,
  TokenUsage,
} from "../provider/CodexTurnTokenUsage.ts";
import type { Skill } from "../chat.ts";
import { parseCodexSkills } from "../tools/codex-rpc.ts";
import { skillMentions } from "../tools/skill-mentions.ts";
import { codexItems } from "./codexItems.ts";

const ThreadResponse = z.object({ thread: z.object({ id: z.string().min(1) }) });
const TurnResponse = z.object({
  turn: z.object({ id: z.string().min(1), status: z.string(), error: z.unknown().optional() }),
});
const Scope = z.object({ threadId: z.string(), turnId: z.string().optional() });
const Delta = z.object({ itemId: z.string(), delta: z.string() });
const Limits = z.object({
  rateLimits: z.object({
    primary: z.object({ resetsAt: z.number().nullish(), usedPercent: z.number() }).nullish(),
    secondary: z.object({ resetsAt: z.number().nullish(), usedPercent: z.number() }).nullish(),
  }),
});
const approvals = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
]);

function codexInput(input: ProviderSession, skills: readonly Skill[]) {
  const byName = new Map(skills.map((skill) => [skill.name, skill]));
  const mentioned = new Set(skillMentions(input.text, (name) => byName.has(name)).map((mention) => mention.name));
  return [
    ...(input.text.trim() ? [{ type: "text", text: input.text, text_elements: [] }] : []),
    ...input.images.map((image) => ({ type: "localImage", path: image.path })),
    ...[...mentioned].flatMap((name) => {
      const skill = byName.get(name);
      return skill ? [{ type: "skill", name: skill.name, path: skill.path }] : [];
    }),
  ];
}

const run = Effect.fn("CodexAdapterV2")(function* (input: ProviderSession) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make(input.binary, ["app-server"], { cwd: input.cwd, shell: false, forceKillAfter: "2 seconds" }),
  );
  const tail = yield* makeStderrTail(handle.stderr);
  const terminal = yield* Deferred.make<Terminal, CodexAppServerError>();
  const items = codexItems(input);
  const usage = makeCodexTurnTokenUsageState();
  let threadId = "";
  let turnId = "";
  let limit: string | null = null;
  function started(id: string) {
    if (turnId) return;
    turnId = id;
    usage.activeTurnId = id;
    input.started(threadId);
  }
  const client = yield* makeCodexAppServerPatchedProtocol({
    stdio: makeChildStdio(handle, tail.awaitDrained),
    terminationError: makeTerminationError(handle, tail.read),
    onTermination: (error) => Deferred.fail(terminal, error).pipe(Effect.asVoid),
    onRequest: ({ method, params }) =>
      approvals.has(method)
        ? Effect.promise((signal) => items.approve(method, params, threadId, turnId, signal))
        : Effect.fail(CodexAppServerRequestError.methodNotFound(method)),
    onNotification: ({ method, params }) =>
      Effect.gen(function* () {
        if (method === "account/rateLimits/updated") {
          const limits = Limits.safeParse(params).data?.rateLimits;
          const exhausted = [limits?.primary, limits?.secondary].find((window) => window && window.usedPercent >= 100);
          limit = resetAt(exhausted?.resetsAt);
          return;
        }
        const scope = Scope.safeParse(params).data;
        if (!threadId || !scope || scope.threadId !== threadId) return;
        if (method === "turn/started") started(TurnResponse.parse(params).turn.id);
        if (!turnId || (scope.turnId && scope.turnId !== turnId)) return;
        switch (method) {
          case "item/agentMessage/delta":
          case "item/plan/delta":
          case "item/reasoning/summaryTextDelta": {
            const { itemId, delta } = Delta.parse(params);
            input.delta(itemId, method.includes("reasoning") ? "reasoning" : "assistant_message", delta);
            break;
          }
          case "item/started":
          case "item/completed":
            items.item(z.object({ item: z.unknown() }).parse(params).item, method === "item/completed");
            break;
          case "thread/tokenUsage/updated": {
            const tokenUsage = z.object({ tokenUsage: TokenUsage }).safeParse(params);
            if (tokenUsage.success) accumulateCodexTurnTokenUsage(usage, turnId, tokenUsage.data.tokenUsage);
            break;
          }
          case "turn/completed": {
            const { turn } = TurnResponse.parse(params);
            if (turn.id !== turnId) return;
            const tokens = completeCodexTurnTokenUsage(
              usage,
              turnId,
              turn.status === "completed",
              input.selection.model,
            );
            const result: Terminal =
              turn.status === "completed" || turn.status === "interrupted"
                ? { status: turn.status, usage: tokens }
                : { status: "failed", failure: failure(JSON.stringify(turn.error), limit), usage: tokens };
            yield* Deferred.succeed(terminal, result);
          }
        }
      }),
  });
  yield* client
    .request("initialize", {
      clientInfo: { name: "matrix_agent_host", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    })
    .pipe(Effect.timeout("30 seconds"));
  yield* client.notify("initialized");
  const policy = {
    approvalPolicy: "untrusted",
    approvalsReviewer: "user",
    cwd: input.cwd,
    model: input.selection.model,
  };
  const method = !input.nativeThreadId ? "thread/start" : input.fork ? "thread/fork" : "thread/resume";
  const thread = yield* client
    .request(method, {
      ...policy,
      sandbox: "read-only",
      ...(input.nativeThreadId ? { threadId: input.nativeThreadId } : {}),
    })
    .pipe(Effect.timeout("2 minutes"));
  threadId = ThreadResponse.parse(thread).thread.id;
  if (input.text.trim() === "/compact" && input.images.length === 0 && input.nativeThreadId) {
    yield* client.request("thread/compact/start", { threadId }).pipe(Effect.timeout("2 minutes"));
  } else {
    const skills = input.text.includes("$")
      ? yield* client.request("skills/list", { cwds: [input.cwd] }).pipe(
          Effect.timeout("20 seconds"),
          Effect.map((raw) => parseCodexSkills(raw, input.cwd)),
          Effect.orElseSucceed((): Skill[] => []),
        )
      : [];
    const effort = input.selection.effort;
    const response = yield* client
      .request("turn/start", {
        ...policy,
        threadId,
        input: codexInput(input, skills),
        sandboxPolicy: { type: "readOnly" },
        summary: "auto",
        ...(effort ? { effort } : {}),
      })
      .pipe(Effect.timeout("2 minutes"));
    started(TurnResponse.parse(response).turn.id);
    input.bindSteer?.(async (text) => {
      await Effect.runPromise(
        client
          .request("turn/steer", {
            threadId,
            expectedTurnId: turnId,
            input: [{ type: "text", text, text_elements: [] }],
          })
          .pipe(Effect.timeout("15 seconds")),
        { signal: input.signal },
      );
    });
  }
  return yield* Deferred.await(terminal).pipe(
    Effect.onInterrupt(() =>
      client.request("turn/interrupt", { threadId, turnId }).pipe(Effect.timeout("2 seconds"), Effect.ignore),
    ),
  );
});

export const codex: ProviderAdapter = (input) =>
  Effect.runPromise(run(input).pipe(Effect.scoped, Effect.provide(NodeServices.layer)), { signal: input.signal });

/**
 * Runs App OS operations for blackboard views (spec 2797 → Data layer). For
 * every request, in order: the name must be known and of the right kind, the
 * input must parse with the contract's strict schema, the view's scopes and
 * grants must allow it (`permissions.ts`), and the handler's result is
 * projected through the contract's output or event schema, so a native field
 * a handler forgets to drop never reaches a view. Failures are App OS codes
 * with fixed messages; detail stays in the log as an error name only.
 *
 * B1 serves apps, chats, agents, notifications and usage. B2 adds the rest of
 * the operations and `POST /api/blackboard/views/:id/data`, which calls this.
 */
import {
  APP_OS_OPERATIONS,
  appOsFailure,
  isAppOsOperationName,
  requiredAppOsScope,
  type AppOsFailure,
} from "@matrix-os/contracts/app-os";
import { agentsOperations, type AgentEventsPort, type AgentsPort } from "./agents.js";
import { appsOperations, type AppsPort } from "./apps.js";
import { chatsOperations, type ChatsPort } from "./chats.js";
import { notificationsOperations, type NotificationsPort } from "./notifications.js";
import type { ViewPermissions } from "./permissions.js";
import { OpError, errorName, type OpContext, type OpHandler, type OpLog, type OpSink } from "./types.js";
import { usageOperations, type UsagePort } from "./usage.js";

export interface BlackboardOpsDeps {
  permissions: Pick<ViewPermissions, "check">;
  /** Each backing module is optional: an operation without one answers `unavailable`. */
  apps?: AppsPort;
  chats?: ChatsPort;
  agents?: AgentsPort;
  agentEvents?: AgentEventsPort;
  notifications?: NotificationsPort;
  usage?: UsagePort;
  log?: OpLog;
}

export type OpCallReply = { ok: true; result: unknown } | AppOsFailure;
export type OpOpenReply = { ok: true; close(): void } | AppOsFailure;

export interface BlackboardOps {
  names(): string[];
  call(name: string, input: unknown, ctx: OpContext): Promise<OpCallReply>;
  open(name: string, input: unknown, ctx: OpContext, sink: OpSink): Promise<OpOpenReply>;
}

const consoleLog: OpLog = { warn: (message, detail) => console.warn(message, detail ?? "") };

export function createBlackboardOps(deps: BlackboardOpsDeps): BlackboardOps {
  const log = deps.log ?? consoleLog;
  const handlers: Record<string, OpHandler> = {
    ...appsOperations(deps.apps),
    ...chatsOperations(deps.chats),
    ...agentsOperations(deps.agents, deps.agentEvents),
    ...notificationsOperations(deps.notifications),
    ...usageOperations(deps.usage),
  };

  function failed(name: string, error: unknown): AppOsFailure {
    if (error instanceof OpError) return appOsFailure(error.code);
    log.warn("[blackboard/ops] operation failed", { op: name, error: errorName(error) });
    return appOsFailure("unavailable");
  }

  /** Name, kind, input and access, in that order. */
  async function admit(name: string, kind: "call" | "subscribe", input: unknown, ctx: OpContext) {
    if (!isAppOsOperationName(name)) return { ok: false, failure: appOsFailure("not_found") } as const;
    const operation = APP_OS_OPERATIONS[name];
    if (operation.kind !== kind) return { ok: false, failure: appOsFailure("invalid_request") } as const;
    const parsed = operation.input.safeParse(input ?? {});
    if (!parsed.success) return { ok: false, failure: appOsFailure("invalid_request") } as const;
    const denied = await deps.permissions.check(ctx.principal.userId, ctx.viewId, requiredAppOsScope(name, parsed.data));
    if (denied) return { ok: false, failure: denied } as const;
    return { ok: true, name, operation, input: parsed.data as never } as const;
  }

  return {
    names: () => Object.keys(handlers),

    async call(name, input, ctx) {
      try {
        const admitted = await admit(name, "call", input, ctx);
        if (!admitted.ok) return admitted.failure;
        // Admission already proved the owner approved the scope for this view.
        if (admitted.name === "permissions.request") return { ok: true, result: { granted: true } };
        const handler = handlers[admitted.name];
        if (handler?.kind !== "call" || admitted.operation.kind !== "call") return appOsFailure("unavailable");
        const projected = admitted.operation.output.safeParse(await handler.run(admitted.input, ctx));
        if (!projected.success) {
          log.warn("[blackboard/ops] result did not match its contract", { op: admitted.name });
          return appOsFailure("unavailable");
        }
        return { ok: true, result: projected.data };
      } catch (error) {
        return failed(name, error);
      }
    },

    async open(name, input, ctx, sink) {
      try {
        const admitted = await admit(name, "subscribe", input, ctx);
        if (!admitted.ok) return admitted.failure;
        const handler = handlers[admitted.name];
        if (handler?.kind !== "subscribe" || admitted.operation.kind !== "subscribe") return appOsFailure("unavailable");
        const schema = admitted.operation.event;
        let closed = false;
        const guarded: OpSink = {
          event(event) {
            if (closed) return;
            const projected = schema.safeParse(event);
            if (projected.success) sink.event(projected.data);
            else log.warn("[blackboard/ops] event did not match its contract", { op: admitted.name });
          },
          close(reason) {
            if (closed) return;
            closed = true;
            sink.close(reason);
          },
        };
        const stream = await handler.open(admitted.input, ctx, guarded);
        return {
          ok: true,
          close() {
            closed = true;
            stream.close();
          },
        };
      } catch (error) {
        return failed(name, error);
      }
    },
  };
}

import type { ReadMissionGoalWorkers } from "@matrix-os/contracts/mission-goal-workers";
import type { ReadPermittedPlacements } from "@matrix-os/contracts/mission-placements";
import type { TerminalWorkspace } from "@matrix-os/contracts";
import {
  APP_OS_KERNEL_SUBMITS_PER_MINUTE, APP_OS_OPERATIONS, appOsFailure, type AppOsCallName, type AppOsCallReply,
} from "@matrix-os/contracts/app-os";
import { isHerdrTerminalRef } from "@matrix-os/contracts/herdr-terminals";
import { createAppFileAdmission } from "../app-files/admission.js";
import type { RequestPrincipal } from "../request-principal.js";
import { terminalRuntimeOwnerAccess } from "../shell/workspace-routes.js";
import type { AppOsAuthorization } from "./authorize.js";

export interface AppOsTerminal { listWorkspaces(options?: { timeoutMs?: number }): Promise<TerminalWorkspace[]> }
export interface AppOsDispatchDeps {
  /** Null when this gateway has no terminal runtime. */
  terminal: AppOsTerminal | null;
  /** The owner set of the native terminal routes. */
  terminalOwnerIds: readonly string[];
  /** `system.describe` (spec 2773 F2). Absent until the public API is wired, which answers `unavailable`. */
  describeSystem?: () => Promise<unknown>;
  /** Handlers domains register for their own operations (spec 2773 S7). Looked up per call. */
  operationHandler?: (operation: AppOsCallName) => AppOsOperationHandler | undefined;
}
/** A domain operation's handler. `input` is already validated against the operation's input schema; `app` is the caller. */
export type AppOsOperationHandler = (
  principal: RequestPrincipal, input: unknown, app?: { identity: string; binding: string }, signal?: AbortSignal, readPermittedPlacements?: ReadPermittedPlacements, readMissionGoalWorkers?: ReadMissionGoalWorkers,
) => Promise<AppOsCallReply>;
type Handler = (principal: RequestPrincipal, authorization: AppOsAuthorization) => Promise<AppOsCallReply>;

/** Runs authorized calls in process. Each result is reduced to the operation's public fields. */
export function createAppOsDispatch(deps: AppOsDispatchDeps) {
  const submits = createAppFileAdmission({
    perAppRatePerMinute: APP_OS_KERNEL_SUBMITS_PER_MINUTE, globalRatePerMinute: Number.POSITIVE_INFINITY, now: () => Date.now(),
  });

  const handlers: Partial<Record<AppOsCallName, Handler>> = {
    // Authorization already needed the scope in its input.
    async "permissions.request"() {
      return { ok: true, result: { granted: true } };
    },
    // Only hosts call this. A host starts the task itself once it is accepted.
    async "kernel.submit"(_principal, { app }) {
      const release = submits.admitApp(app.identity);
      if (!release) return appOsFailure("busy");
      release();
      return { ok: true, result: { accepted: true } };
    },
    async "system.describe"() {
      if (!deps.describeSystem) return appOsFailure("unavailable");
      return { ok: true, result: await deps.describeSystem() };
    },
    async "terminal.tabs.list"(principal) {
      if (!deps.terminal) return appOsFailure("unavailable");
      const access = terminalRuntimeOwnerAccess(principal, deps.terminalOwnerIds);
      if (access !== "allowed") return appOsFailure(access);
      const workspaces = await deps.terminal.listWorkspaces();
      // One Herdr ref would fail the whole reply's schema, so they go first.
      return { ok: true, result: { workspaces: workspaces.filter(workspace => !isHerdrTerminalRef({ workspaceId: workspace.id })).map(workspace => ({
        ...workspace,
        tabs: workspace.tabs.map(tab => ({ ...tab, ref: { workspaceId: workspace.id, tabId: tab.id } })),
      })) } };
    },
  };

  return async (
    operation: AppOsCallName, principal: RequestPrincipal, authorization: AppOsAuthorization, signal?: AbortSignal,
    readPermittedPlacements?: ReadPermittedPlacements, readMissionGoalWorkers?: ReadMissionGoalWorkers,
  ): Promise<AppOsCallReply> => {
    const core = handlers[operation];
    const domain = core ? undefined : deps.operationHandler?.(operation);
    if (!core && !domain) return appOsFailure("unavailable");
    const reply = core ? await core(principal, authorization) : await domain!(principal, authorization.input, authorization.app, signal, readPermittedPlacements, readMissionGoalWorkers);
    if (!reply.ok) return reply;
    const projected = APP_OS_OPERATIONS[operation].output.safeParse(reply.result);
    if (projected.success) return { ok: true, result: projected.data };
    console.warn("[app-os] result does not match its contract", { operation });
    return appOsFailure("unavailable");
  };
}

import { appOsFailure, type AppOsCallName, type AppOsCallReply, type AppOsErrorCode, type AppOsInput } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS, type PublicApiBinding } from "@matrix-os/contracts/public-api";
import { approvalReviewFrom, RABBIT_ERROR_HTTP } from "@matrix-os/contracts/rabbits";
import type { Hono } from "hono";
import type { BotContinuationAdmitter } from "../bots/continuations.js";
import { BotInteractionError, type BotInteractionService } from "../bots/interactions.js";
import type { createBotInteractionsRepository } from "../bots/repositories/interactions.js";
import { registerOperationHandler, type OperationContext } from "../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../request-principal.js";
import { RabbitError } from "./errors.js";
import { invokeRabbitRoute } from "./routes.js";
import type { RabbitService } from "./service.js";

type RabbitOperation = Extract<AppOsCallName, `rabbits.${string}`>;
type NativeOperation = Exclude<RabbitOperation, "rabbits.needs.approve" | `rabbits.employees.${string}`>;
type RouteCall = { path: string; method: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown };
type NativeRoutes = { [N in NativeOperation]: (input: AppOsInput<N>) => RouteCall };

const id = encodeURIComponent;
const read = (suffix = "", query?: Record<string, unknown>): RouteCall => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) params.set(key, String(value));
  }
  return { path: `/api/rabbits${suffix}${params.size ? `?${params}` : ""}`, method: "GET" };
};
const write = (method: "POST" | "PATCH" | "DELETE", suffix: string, body?: unknown): RouteCall =>
  ({ path: `/api/rabbits${suffix}`, method, body });

const nativeRoutes: NativeRoutes = {
  "rabbits.list": (input) => read("", input),
  "rabbits.get": ({ rabbitId }) => read(`/${id(rabbitId)}`),
  "rabbits.mailbox.state": ({ rabbitId, organizationId }) => read(`/${id(rabbitId)}/mailbox`, { organizationId }),
  "rabbits.mailbox.accounts": ({ rabbitId, organizationId }) => read(`/${id(rabbitId)}/mailbox/accounts`, { organizationId }),
  "rabbits.mailbox.identities": ({ rabbitId, key, organizationId }) => read(`/${id(rabbitId)}/mailbox/identities`, { key, organizationId }),
  "rabbits.mailbox.inbox": ({ rabbitId, organizationId }) => read(`/${id(rabbitId)}/mailbox/inbox`, { organizationId }),
  "rabbits.mailbox.update": ({ rabbitId, organizationId, ...body }) => ({ ...read(`/${id(rabbitId)}/mailbox`, { organizationId }), method: "POST", body }),
  "rabbits.profile": ({ rabbitId }) => read(`/${id(rabbitId)}/profile`),
  "rabbits.update": ({ rabbitId, patch }) => write("PATCH", `/${id(rabbitId)}`, patch),
  "rabbits.pause": ({ rabbitId, ...body }) => write("POST", `/${id(rabbitId)}/pause`, body),
  "rabbits.resume": ({ rabbitId, ...body }) => write("POST", `/${id(rabbitId)}/resume`, body),
  "rabbits.archive": ({ rabbitId, ...body }) => write("POST", `/${id(rabbitId)}/archive`, body),
  "rabbits.unarchive": ({ rabbitId }) => write("POST", `/${id(rabbitId)}/unarchive`, {}),
  "rabbits.autonomy.set": ({ rabbitId, ...body }) => write("POST", `/${id(rabbitId)}/autonomy`, body),
  "rabbits.handle.resolve": (input) => read("/resolve-handle", input),
  "rabbits.life_events.list": ({ rabbitId }) => read(`/${id(rabbitId)}/life-events`),

  "rabbits.memory.list": ({ rabbitId }) => read(`/${id(rabbitId)}/memory`),
  "rabbits.memory.pin": ({ rabbitId, itemId, ...body }) => write("POST", `/${id(rabbitId)}/memory/${id(itemId)}/pin`, body),
  "rabbits.memory.unpin": ({ rabbitId, itemId, ...body }) => write("POST", `/${id(rabbitId)}/memory/${id(itemId)}/unpin`, body),
  "rabbits.memory.edit": ({ rabbitId, itemId, ...body }) => write("PATCH", `/${id(rabbitId)}/memory/${id(itemId)}`, body),

  "rabbits.drafts.create": (body) => write("POST", "/drafts", body),
  "rabbits.drafts.list": (input) => read("/drafts", input),
  "rabbits.drafts.get": ({ draftId }) => read(`/drafts/${id(draftId)}`),
  "rabbits.drafts.update": ({ draftId, patch }) => write("PATCH", `/drafts/${id(draftId)}`, patch),
  "rabbits.drafts.discard": ({ draftId, ...body }) => write("DELETE", `/drafts/${id(draftId)}`, body),
  "rabbits.drafts.hatch": ({ draftId, ...body }) => write("POST", `/drafts/${id(draftId)}/hatch`, body),
  "rabbits.templates.list": () => read("/templates"),

  "rabbits.needs.items": ({ rabbitId }) => read(`/${id(rabbitId)}/needs/items`),
  // The R.10 routes re-check the interactive owner, derive the class from the pending approval and own the 409.
  "rabbits.needs.grant": ({ rabbitId, itemId, baseRevision }) => write("POST", `/${id(rabbitId)}/needs/items/${id(itemId)}/grant`, { baseRevision }),
  "rabbits.needs.snooze": ({ rabbitId, itemId }) => write("POST", `/${id(rabbitId)}/needs/items/${id(itemId)}/snooze`, {}),
  "rabbits.skills.list": ({ rabbitId }) => read(`/${id(rabbitId)}/skills`),
  "rabbits.activity.list": ({ rabbitId, ...query }) => read(`/${id(rabbitId)}/activity`, query),
  "rabbits.activity.get": ({ rabbitId, taskId }) => read(`/${id(rabbitId)}/activity/${id(taskId)}`),

  "rabbits.warrens.list": () => read("/warrens"),
  "rabbits.warrens.create": (body) => write("POST", "/warrens", body),
  "rabbits.warrens.get": ({ warrenId }) => read(`/warrens/${id(warrenId)}`),
  "rabbits.warrens.remove": ({ warrenId, ...body }) => write("DELETE", `/warrens/${id(warrenId)}`, body),
  "rabbits.warrens.members.add": ({ warrenId, ...body }) => write("POST", `/warrens/${id(warrenId)}/members`, body),
  "rabbits.warrens.members.remove": ({ warrenId, ...body }) => write("DELETE", `/warrens/${id(warrenId)}/members`, body),
  "rabbits.warrens.cards.add": ({ warrenId, ...body }) => write("POST", `/warrens/${id(warrenId)}/cards`, body),
  "rabbits.warrens.cards.move": ({ warrenId, cardId, patch }) => write("PATCH", `/warrens/${id(warrenId)}/cards/${id(cardId)}`, patch),
  "rabbits.warrens.cards.remove": ({ warrenId, cardId, ...body }) => write("DELETE", `/warrens/${id(warrenId)}/cards/${id(cardId)}`, body),
  "rabbits.warrens.memory.add": ({ warrenId, ...body }) => write("POST", `/warrens/${id(warrenId)}/memory`, body),
  "rabbits.warrens.memory.remove": ({ warrenId, itemId }) => write("DELETE", `/warrens/${id(warrenId)}/memory/${id(itemId)}`),

  "rabbits.relationships.list": () => read("/relationships"),
  "rabbits.relationships.add": (body) => write("POST", "/relationships", body),
  "rabbits.relationships.remove": ({ relationshipId }) => write("DELETE", `/relationships/${id(relationshipId)}`),
  "rabbits.routine.day": (input) => read("/routine", input),
};

type Failure = Exclude<AppOsErrorCode, "approval_required">;
const NATIVE_FAILURES: Partial<Record<number, Failure>> = {
  400: "invalid_request", 401: "denied", 403: "denied", 404: "not_found", 409: "conflict", 413: "too_large", 429: "busy",
};
const INTERACTION_FAILURES: Record<BotInteractionError["code"], Failure> = {
  invalid_request: "invalid_request", not_found: "not_found", conflict: "conflict", expired: "conflict", unavailable: "unavailable",
};

export interface RabbitOperationApproval {
  interactions: Pick<BotInteractionService, "resolve">;
  admitContinuation: BotContinuationAdmitter;
}

interface OperationServices {
  routes: Hono;
  rabbits: RabbitService;
  getInteraction: ReturnType<typeof createBotInteractionsRepository>["get"];
  ensureReady(): Promise<void>;
  approval?: RabbitOperationApproval;
}

async function approve(
  services: OperationServices, principal: RequestPrincipal, input: AppOsInput<"rabbits.needs.approve" | `rabbits.employees.${string}`>, signal?: AbortSignal,
): Promise<AppOsCallReply> {
  const { approval, getInteraction, rabbits } = services;
  if (!approval) return appOsFailure("unavailable");
  await services.ensureReady();
  const review = await getInteraction({ ownerId: principal.userId, interactionId: input.interactionId });
  if (!review || review.chatId !== input.chatId || review.responderActorId !== principal.userId || review.kind !== "approval") {
    return appOsFailure("not_found");
  }
  if (review.status === "pending" && review.revision !== input.baseRevision) return appOsFailure("conflict");
  if (!approvalReviewFrom(review.payload)) return appOsFailure("denied");
  await rabbits.get(principal.userId, review.botId);
  if (signal?.aborted) return appOsFailure("unavailable");
  // The canonical interaction resolver checks the responder, revision, expiry and replay in its transaction.
  const resolved = await approval.interactions.resolve(principal.userId, input.chatId, input.interactionId, {
    kind: "approval", decision: "approve", baseRevision: input.baseRevision,
  });
  if (resolved.continuation) await approval.admitContinuation(principal, resolved.continuation, signal);
  return { ok: true, result: resolved.response };
}

function allowedCaller(name: RabbitOperation, principal: RequestPrincipal, context: OperationContext): boolean {
  const binding: PublicApiBinding = PUBLIC_API_BINDINGS[name];
  if (context.caller.kind === "app") return binding.grantableTo.includes("app") && binding.grantableTo.includes("view");
  if (principal.source === "api-token") return binding.grantableTo.includes("token");
  if (binding.grantableTo.length > 0) return true;
  // Both dispatcher entry points reject delegated run bearers before reaching domain handlers.
  return principal.source === "jwt" || principal.source === "platform-verified";
}

/** Registered beside the native routes so all callers use the same domain services and authorization rules. */
export function registerRabbitOperations(services: OperationServices): () => void {
  async function run(
    name: RabbitOperation, principal: RequestPrincipal, context: OperationContext, work: () => Promise<AppOsCallReply>,
  ): Promise<AppOsCallReply> {
    try {
      if (!(await context.isEnabled("studio_v2_rabbits")) || context.signal?.aborted) return appOsFailure("unavailable");
      if (!allowedCaller(name, principal, context)) return appOsFailure("denied");
      return await work();
    } catch (error: unknown) {
      if (error instanceof BotInteractionError) return appOsFailure(INTERACTION_FAILURES[error.code]);
      if (error instanceof RabbitError) return appOsFailure(NATIVE_FAILURES[RABBIT_ERROR_HTTP[error.code].status] ?? "unavailable");
      console.warn("[rabbits] operation failed", { name, error: error instanceof Error ? error.name : "UnknownError" });
      return appOsFailure("unavailable");
    }
  }

  function registerNative<N extends NativeOperation>(name: N): () => void {
    return registerOperationHandler(name, (principal, input, context) => run(name, principal, context, async () => {
      const { path, method, body } = nativeRoutes[name](input);
      const response = await invokeRabbitRoute(services.routes, principal, path, {
        method, signal: context.signal,
        ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) return appOsFailure(NATIVE_FAILURES[response.status] ?? "unavailable");
      return { ok: true, result: await response.json() };
    }));
  }

  const releases: Array<() => void> = [];
  const close = () => { for (const release of releases.splice(0)) release(); };
  try {
    for (const name of Object.keys(nativeRoutes) as NativeOperation[]) releases.push(registerNative(name));
    releases.push(registerOperationHandler("rabbits.needs.approve", (principal, input, context) =>
      run("rabbits.needs.approve", principal, context, () => approve(services, principal, input, context.signal))));
  } catch (error: unknown) {
    close();
    throw error;
  }
  return close;
}

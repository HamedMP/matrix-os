import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  CanonicalChatIdSchema, CanonicalChatRecordSchema, CanonicalChatRewindStateSchema, CanonicalForkChatRequestSchema, CanonicalForkChatResponseSchema,
  CanonicalRewindChatRequestSchema, CanonicalRewindChatResponseSchema, CanonicalUndoRewindRequestSchema,
} from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import { ChatForkGoogleContextError, ChatForkRequestMismatchError, ChatForkTargetError, ChatForkTooLargeError, type ChatForkRepository } from "./fork-repository.js";
import { ws5GateEnabled } from "./ws5-gates.js";
import { ChatRewindUnavailableError, type ChatRewindRepository, type ChatRewindResult } from "./rewind-repository.js";
import { cancelRunForRewind, type RewindRunCanceller } from "./rewind-cancel.js";
import { Ws5UnavailableError, ws5RouteFailure, ws5SafeError } from "./ws5-route-errors.js";
import { ChatBusyError } from "./errors.js";

const LABEL = "chat/branching";

export interface ChatBranchingRouteOptions {
  fork: ChatForkRepository | null;
  rewind?: ChatRewindRepository | null;
  /** The existing run cancel path; a confirmed "Stop and rewind" answers 503 without it. */
  cancelRun?: RewindRunCanceller;
  cancelTimeoutMs?: number;
  getPrincipal(context: Context): RequestPrincipal;
  env?: Readonly<Record<string, string | undefined>>;
}

function branchingFailure(context: Context, error: unknown) {
  if (error instanceof ChatBusyError) {
    return context.json({
      error: ws5SafeError("chat_busy", "This Chat already has an active Run."),
      activeRunId: error.activeRunId,
    }, 409);
  }
  if (error instanceof ChatForkTooLargeError) {
    return context.json({ error: ws5SafeError("resource_unavailable", "This chat is too long to fork here. Fork from an earlier reply.") }, 413);
  }
  if (error instanceof ChatForkGoogleContextError) {
    return context.json({ error: ws5SafeError("chat_conflict", "Chats with Google data can't be forked yet.") }, 409);
  }
  if (error instanceof ChatForkRequestMismatchError) {
    return context.json({ error: ws5SafeError("chat_conflict", "That fork request was already used. Try again.") }, 409);
  }
  if (error instanceof ChatForkTargetError) {
    return context.json({ error: ws5SafeError("chat_conflict", "That reply can't be forked. Refresh and try again.") }, 409);
  }
  if (error instanceof ChatRewindUnavailableError) {
    const message = error.reason === "undo_expired" ? "This rewind can't be undone after a new message."
      : error.reason === "nothing_to_rewind" ? "There is nothing after this reply to rewind." : "That reply can't be rewound. Refresh and try again.";
    return context.json({ error: ws5SafeError("chat_conflict", message) }, 409);
  }
  return ws5RouteFailure(context, error, LABEL);
}

function rewindJson(result: ChatRewindResult) {
  return CanonicalRewindChatResponseSchema.parse({ rewind: result.rewind, record: CanonicalChatRecordSchema.parse(result.record) });
}

/** R1 fork (and, from A2, rewind). Off with `studio_v2_chat` or `MATRIX_CHAT_BRANCHING=off`: 503, never 404. */
export function createChatBranchingRoutes(options: ChatBranchingRouteOptions): Hono {
  const routes = new Hono();
  const owner = (context: Context) => ({ type: "personal" as const, ownerId: options.getPrincipal(context).userId });
  const gate = () => {
    if (!ws5GateEnabled("studio_v2_chat", options.env)) throw new Ws5UnavailableError("studio_v2_chat is off");
  };
  routes.post("/api/chats/:chatId/fork", bodyLimit({ maxSize: 8 * 1024 }), async (context) => {
    try {
      const forker = owner(context);
      gate();
      if (!options.fork) throw new Ws5UnavailableError("fork repository missing");
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const request = CanonicalForkChatRequestSchema.parse(await context.req.json());
      const result = await options.fork.fork(forker, chatId, request);
      return context.json(CanonicalForkChatResponseSchema.parse({
        record: CanonicalChatRecordSchema.parse(result.record), parent: result.parent, copiedMessages: result.copiedMessages,
      }), 201);
    } catch (error: unknown) { return branchingFailure(context, error); }
  });
  const rewinds = () => {
    if (!options.rewind) throw new Ws5UnavailableError("rewind repository missing");
    return options.rewind;
  };
  routes.post("/api/chats/:chatId/rewind", bodyLimit({ maxSize: 4 * 1024 }), async (context) => {
    try {
      const principal = owner(context);
      gate();
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const request = CanonicalRewindChatRequestSchema.parse(await context.req.json());
      if (request.restoreFiles) {
        return context.json({ error: ws5SafeError("chat_conflict", "Files can't be restored on this computer yet. Rewind the chat only.") }, 409);
      }
      // The cancel settles here, outside any transaction; the rewind transaction then re-checks for an active run.
      await cancelRunForRewind({
        rewinds: rewinds(), ...(options.cancelRun ? { cancelRun: options.cancelRun } : {}),
        ...(options.cancelTimeoutMs === undefined ? {} : { timeoutMs: options.cancelTimeoutMs }),
      }, principal, chatId, request);
      return context.json(rewindJson(await rewinds().rewind(principal, chatId, request)));
    } catch (error: unknown) { return branchingFailure(context, error); }
  });
  routes.post("/api/chats/:chatId/rewinds/:rewindId/undo", bodyLimit({ maxSize: 4 * 1024 }), async (context) => {
    try {
      const principal = owner(context);
      gate();
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const request = CanonicalUndoRewindRequestSchema.parse(await context.req.json());
      return context.json(rewindJson(await rewinds().undo(principal, chatId, context.req.param("rewindId"), request)));
    } catch (error: unknown) { return branchingFailure(context, error); }
  });
  routes.get("/api/chats/:chatId/rewinds/latest", async (context) => {
    try {
      const principal = owner(context);
      gate();
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      return context.json(CanonicalChatRewindStateSchema.parse({ latest: await rewinds().latest(principal, chatId) }));
    } catch (error: unknown) { return branchingFailure(context, error); }
  });
  return routes;
}

import { acceptsBotSlackReviewPolicy, ChatBotCreationWireVersionSchema, projectChatBotCreationFrame } from "@matrix-os/contracts";
import { projectChatRecipeSources } from "./recipe-source-wire.js";
import { ChatMetadataVersionSchema, projectChatMetadata, ChatImportSourceVersionSchema, projectChatImportSource } from "./metadata-wire.js";
import { projectChatFundingErrors } from "./funding-error-wire.js";
import { ChatFundingWireVersionSchema } from "@matrix-os/contracts";
import { ChatReadStateWireVersionSchema, projectChatReadStateResponse } from "@matrix-os/contracts";
import {
  ChatAssistantTextWireVersionSchema,
  ChatQuestionDescriptionWireVersionSchema,
  ChatCommandPreviewWireVersionSchema,
  ChatEventWireVersionSchema,
  ChatInputWireVersionSchema,
  ChatMessageWireVersionSchema,
  ChatRoutineReceiptWireVersionSchema,
  ChatFollowUpSuggestionsVersionSchema,
  projectChatEventFrame,
  projectChatMessageFrame,
} from "@matrix-os/contracts";
import { CanonicalChatEventCursorSchema, type CanonicalChatTransportFrame } from "@matrix-os/contracts";
import { type Context, type Hono } from "hono";
import { isInteractiveOwnerPrincipal, type RequestPrincipal } from "../request-principal.js";
import type {
  CanonicalChatEventStreamSession,
  createCanonicalChatEventStream,
} from "./event-stream.js";

const MAX_FRAME_BYTES = 16 * 1024;
const MAX_PENDING_CHUNKS = 320;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const CURSOR_TEXT = /^(0|[1-9]\d*)$/;

function parseCursor(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!CURSOR_TEXT.test(value)) throw new Error("InvalidCursor");
  return CanonicalChatEventCursorSchema.parse(Number(value));
}

function acceptsEventStream(value: string | undefined): boolean {
  return value?.split(",").some((entry) => entry.trim().split(";", 1)[0]?.toLowerCase() === "text/event-stream") ?? false;
}

function encodeFrame(encoder: TextEncoder, frame: CanonicalChatTransportFrame): Uint8Array {
  const json = JSON.stringify(frame);
  if (encoder.encode(json).byteLength > (frame.type === "chat.content" ? 512 * 1024 - 1024 : MAX_FRAME_BYTES)) throw new Error("FrameTooLarge");
  const id = frame.type === "chat.event" || frame.type === "chat.content" ? `id: ${frame.event.cursor}\n` : "";
  return encoder.encode(`${id}data: ${json}\n\n`);
}

export function registerCanonicalChatEventHttpRoute(options: {
  app: Hono;
  stream: Pick<ReturnType<typeof createCanonicalChatEventStream>, "open">;
  getPrincipal(context: Context): RequestPrincipal;
  heartbeatIntervalMs?: number;
  setIntervalFn?: (callback: () => void, delay: number) => unknown;
  clearIntervalFn?: (timer: unknown) => void;
}): void {
  const heartbeatIntervalMs = Math.max(1_000, options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS);
  const setIntervalFn = options.setIntervalFn ?? ((callback, delay) => setInterval(callback, delay));
  const clearIntervalFn = options.clearIntervalFn ?? ((timer) => clearInterval(timer as ReturnType<typeof setInterval>));

  options.app.get("/api/chats/events", (context) => {
    if (!acceptsEventStream(context.req.header("accept"))) {
      return context.json({ error: "Event stream required" }, 406);
    }

    let cursor: number | undefined;
    try {
      const lastEventId = context.req.header("last-event-id");
      cursor = parseCursor(lastEventId === undefined ? context.req.query("cursor") : lastEventId);
    } catch (error: unknown) {
      if (!(error instanceof Error)) console.warn("[chat/event-http-route] Cursor validation failed: UnknownError");
      return context.json({ error: "Invalid stream cursor" }, 400);
    }

    const importSourceVersion = ChatImportSourceVersionSchema.safeParse(context.req.query("importSourceVersion"));
    if (!importSourceVersion.success || (context.req.queries("importSourceVersion")?.length ?? 0) > 1) return context.json({ error: "Unsupported import source version" }, 400);
    const assistantTextVersion = ChatAssistantTextWireVersionSchema.safeParse(context.req.query("assistantTextVersion"));
    if (!assistantTextVersion.success || (context.req.queries("assistantTextVersion")?.length ?? 0) > 1) return context.json({ error: "Unsupported assistant text version" }, 400);
    const questionDescriptionVersion = ChatQuestionDescriptionWireVersionSchema.safeParse(context.req.query("questionDescriptionVersion"));
    if (!questionDescriptionVersion.success || (context.req.queries("questionDescriptionVersion")?.length ?? 0) > 1) return context.json({ error: "Unsupported question description version" }, 400);
    const routineReceiptVersion = ChatRoutineReceiptWireVersionSchema.safeParse(context.req.query("routineReceiptVersion"));
    if (!routineReceiptVersion.success || (context.req.queries("routineReceiptVersion")?.length ?? 0) > 1) {
      return context.json({ error: "Unsupported routine receipt version" }, 400);
    }
    const followUp = ChatFollowUpSuggestionsVersionSchema.safeParse(context.req.query("followUpSuggestions"));
    if (!followUp.success || (context.req.queries("followUpSuggestions")?.length ?? 0) > 1) {
      return context.json({ error: "Unsupported follow-up suggestions version" }, 400);
    }
    const messageVersion = ChatMessageWireVersionSchema.safeParse(context.req.query("messageVersion"));
    if (!messageVersion.success) return context.json({ error: "Unsupported message version" }, 400);
    const inputVersion = ChatInputWireVersionSchema.safeParse(context.req.query("inputVersion"));
    if (!inputVersion.success) return context.json({ error: "Unsupported input version" }, 400);
    const commandPreviewVersion = ChatCommandPreviewWireVersionSchema.safeParse(context.req.query("commandPreviewVersion"));
    if (!commandPreviewVersion.success || (context.req.queries("commandPreviewVersion")?.length ?? 0) > 1) {
      return context.json({ error: "Unsupported command preview version" }, 400);
    }
    const metadataVersion = ChatMetadataVersionSchema.safeParse(context.req.header("x-matrix-chat-metadata"));
    if (!metadataVersion.success) return context.json({ error: "Unsupported metadata version" }, 400);
    const fundingVersion = ChatFundingWireVersionSchema.safeParse(context.req.query("fundingVersion"));
    if (!fundingVersion.success || (context.req.queries("fundingVersion")?.length ?? 0) > 1) return context.json({ error: "Unsupported funding version" }, 400);
    const readStateVersion = ChatReadStateWireVersionSchema.safeParse(context.req.query("readStateVersion"));
    if (!readStateVersion.success) return context.json({ error: "Unsupported read-state version" }, 400);
    const eventVersion = ChatEventWireVersionSchema.safeParse(context.req.query("eventVersion"));
    if (!eventVersion.success) return context.json({ error: "Unsupported event version" }, 400);
    const botCreationVersion = ChatBotCreationWireVersionSchema.safeParse(context.req.query("botCreationVersion"));
    if (!botCreationVersion.success || (context.req.queries("botCreationVersion")?.length ?? 0) > 1) return context.json({ error: "Unsupported Bot drafting version" }, 400);
    const includeSlackReviewPolicy = acceptsBotSlackReviewPolicy(context.req.header("Accept"));
    const encoder = new TextEncoder();
    const principal = options.getPrincipal(context);
    const followUpSuggestions = isInteractiveOwnerPrincipal(context, principal) ? followUp.data : undefined;
    const protocol = context.req.header("x-matrix-chat-protocol");
    if (protocol !== undefined && protocol !== "1" && protocol !== "2") return context.json({ error: "Unsupported stream protocol" }, 400);
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let session: CanonicalChatEventStreamSession | undefined;
    let heartbeatTimer: unknown;
    let closed = false;

    const close = (cancelled = false): void => {
      if (closed) return;
      closed = true;
      if (heartbeatTimer !== undefined) {
        clearIntervalFn(heartbeatTimer);
        heartbeatTimer = undefined;
      }
      session?.onClose();
      if (cancelled) return;
      try {
        controller.close();
      } catch (error: unknown) {
        console.warn("[chat/event-http-route] Response close failed:", error instanceof Error ? error.name : "UnknownError");
      }
    };

    const body = new ReadableStream<Uint8Array>({
      start(next) {
        controller = next;
      },
      cancel() {
        close(true);
      },
    }, protocol === "2" ? new ByteLengthQueuingStrategy({ highWaterMark: 8 * 1024 * 1024 })
      : new CountQueuingStrategy({ highWaterMark: MAX_PENDING_CHUNKS }));

    const sink = {
      send(frame: CanonicalChatTransportFrame): boolean {
        if (closed || (controller.desiredSize ?? 0) <= 0) return false;
        try {
          const projected = projectChatBotCreationFrame(projectChatMessageFrame(
            projectChatEventFrame(frame, eventVersion.data),
            messageVersion.data, inputVersion.data, commandPreviewVersion.data, assistantTextVersion.data, questionDescriptionVersion.data, routineReceiptVersion.data,
            followUpSuggestions,
          ), botCreationVersion.data, includeSlackReviewPolicy);
          const readProjected = projected.type === "chat.content" ? {
            ...projected, content: projectChatReadStateResponse(projected.content, readStateVersion.data),
          } : projected;
          controller.enqueue(encodeFrame(encoder, projectChatFundingErrors(projectChatMetadata(projectChatRecipeSources(projectChatImportSource(readProjected, importSourceVersion.data)), metadataVersion.data), fundingVersion.data)));
          return true;
        } catch (error: unknown) {
          console.warn("[chat/event-http-route] Frame enqueue failed:", error instanceof Error ? error.name : "UnknownError");
          return false;
        }
      },
      close,
    };

    void Promise.resolve()
      .then(() => closed
        ? undefined
        : options.stream.open({
            sink,
            principal,
            ...(protocol === "2" ? { content: true } : {}),
            ...(cursor === undefined ? {} : { cursor }),
          }))
      .then((opened) => {
        if (!opened) return;
        session = opened;
        if (closed) {
          opened.onClose();
          return;
        }
        heartbeatTimer = setIntervalFn(() => {
          if (closed || (controller.desiredSize ?? 0) <= 0) {
            close();
            return;
          }
          try {
            controller.enqueue(encoder.encode(": heartbeat\n\n"));
            session?.touch();
          } catch (error: unknown) {
            console.warn("[chat/event-http-route] Heartbeat failed:", error instanceof Error ? error.name : "UnknownError");
            close();
          }
        }, heartbeatIntervalMs);
      })
      .catch((error: unknown) => {
        console.warn("[chat/event-http-route] Attach failed:", error instanceof Error ? error.name : "UnknownError");
        sink.send({
          type: "chat.stream.error",
          error: {
            code: "chat_stream_unavailable",
            safeMessage: "Chat updates are temporarily unavailable.",
            retryable: true,
            recoveryActions: ["retry"],
          },
        });
        close();
      });

    return new Response(body, {
      headers: {
        "cache-control": "no-store, no-transform",
        "content-type": "text/event-stream; charset=utf-8",
        "x-accel-buffering": "no",
      },
    });
  });
}

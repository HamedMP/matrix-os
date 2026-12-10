import { AgentThreadIdSchema, AgentThreadSnapshotSchema, CanonicalChatIdSchema, type NotificationView } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { terminalRefKey, isCanonicalShellSessionId } from "@/components/terminal/terminal-session-id";
import type { BrowserNotificationScope } from "./web-notification-client";

type Target = NotificationView["target"];
type BrowserNotificationHandoff = { id: string; target: Target };

export function browserNotificationUrl(handoff: BrowserNotificationHandoff, scope: BrowserNotificationScope): URL {
  const url = new URL("/", window.location.origin);
  if (scope.handle && scope.runtimeSlot) {
    url.pathname = "/vm/" + scope.handle;
    url.searchParams.set("runtime", scope.runtimeSlot);
  }
  if (handoff.target.type === "chat") url.searchParams.set("chat", handoff.target.chatId);
  else url.searchParams.set("thread", handoff.target.threadId);
  url.searchParams.set("notification", handoff.id);
  return url;
}

export function readBrowserNotificationHandoff(search: URLSearchParams): BrowserNotificationHandoff | null {
  const ids = search.getAll("notification");
  const chats = search.getAll("chat");
  const threads = search.getAll("thread");
  const id = z.uuid().safeParse(ids.length === 1 ? ids[0] : null);
  if (!id.success) return null;
  if (chats.length === 1 && threads.length === 0) {
    const chat = CanonicalChatIdSchema.safeParse(chats[0]);
    return chat.success ? { id: id.data, target: { type: "chat", chatId: chat.data } } : null;
  }
  if (threads.length === 1 && chats.length === 0) {
    const thread = AgentThreadIdSchema.safeParse(threads[0]);
    return thread.success ? { id: id.data, target: { type: "thread", threadId: thread.data } } : null;
  }
  return null;
}

export async function notificationThreadTerminal(
  gatewayUrl: string, threadId: string, signal: AbortSignal,
): Promise<string | null> {
  const id = AgentThreadIdSchema.safeParse(threadId);
  if (!id.success) return null;
  try {
    const response = await fetch(gatewayUrl + "/api/coding-agents/threads/" + id.data, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
    });
    if (!response.ok || signal.aborted) return null;
    const parsed = AgentThreadSnapshotSchema.safeParse(await response.json());
    if (!parsed.success || parsed.data.thread.id !== id.data || signal.aborted) return null;
    const { terminalRef, terminalSessionId } = parsed.data.thread;
    if (terminalRef) return terminalRefKey(terminalRef);
    return terminalSessionId && isCanonicalShellSessionId(terminalSessionId) ? terminalSessionId : null;
  } catch (error) {
    if (!signal.aborted) console.warn("[notifications] could not find the thread's terminal:", (error as Error).name);
    return null;
  }
}

export async function acknowledgeOpenedNotification(
  gatewayUrl: string, id: string, signal: AbortSignal,
): Promise<boolean> {
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return false;
  try {
    const response = await fetch(gatewayUrl + "/api/notifications/" + parsed.data + "/opened", {
      method: "POST",
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    });
    return response.ok;
  } catch (error) {
    if (!signal.aborted) console.warn("[notifications] could not confirm open:", (error as Error).name);
    return false;
  }
}

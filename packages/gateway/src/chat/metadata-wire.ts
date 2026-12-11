import { z } from "zod/v4";

export const ChatMetadataVersionSchema = z.enum(["0", "1"]).default("0");

/** Only validated response envelopes enter here; never rewrite persisted records. */
export function projectChatMetadata<T>(value: T, version: "0" | "1"): T {
  if (version === "1") return value;
  function project(input: unknown, depth: number): unknown {
    if (depth > 4 || input === null || typeof input !== "object") return input;
    if (Array.isArray(input)) return input.map((item) => project(item, depth + 1));
    const result = { ...input } as Record<string, unknown>;
    if (result.chat && typeof result.chat === "object") {
      const { titleVersion: _titleVersion, activityAt, archivedAt: _archivedAt, ...chat } = result.chat as Record<string, unknown>;
      // Released clients sort updatedAt themselves. Give those clients stable activity.
      result.chat = { ...chat, ...(typeof activityAt === "string" ? { updatedAt: activityAt } : {}) };
    }
    for (const key of ["record", "items", "content"]) {
      if (key in result) result[key] = project(result[key], depth + 1);
    }
    return result;
  }
  return project(value, 0) as T;
}

function omitNavigationItemField<T extends { items: readonly object[] }>(value: T, field: string): T {
  return { ...value, items: value.items.map(item => {
    if (!(field in item)) return item;
    const { [field]: _omitted, ...rest } = item as Record<string, unknown>;
    return rest;
  }) };
}

export const ChatLastReplyVersionSchema = z.enum(["0", "1"]).default("0");

/** The agent's last reply time on navigation items is opt-in (`X-Matrix-Chat-Last-Reply: 1`): released clients parse strictly. */
export function projectChatLastReply<T extends { items: readonly object[] }>(value: T, version: "0" | "1"): T {
  return version === "1" ? value : omitNavigationItemField(value, "lastReplyAt");
}

export const ChatLastFailureVersionSchema = z.enum(["0", "1"]).default("0");

/**
 * The latest run's failure on navigation items is opt-in (`X-Matrix-Chat-Failure: 1`), separately from the reply time:
 * clients built for the reply time parse strictly too.
 */
export function projectChatLastFailure<T extends { items: readonly object[] }>(value: T, version: "0" | "1"): T {
  return version === "1" ? value : omitNavigationItemField(value, "lastFailure");
}

export type ChatNavigationWireVersions = { lastReply: "0" | "1"; lastFailure: "0" | "1"; currentAction: "0" | "1" };

/** The navigation routes' item opt-ins; undefined when a header has a value other than "0" or "1". */
export function chatNavigationWireVersions(header: (name: string) => string | undefined): ChatNavigationWireVersions | undefined {
  const lastReply = ChatLastReplyVersionSchema.safeParse(header("x-matrix-chat-last-reply"));
  const lastFailure = ChatLastFailureVersionSchema.safeParse(header("x-matrix-chat-failure"));
  const currentAction = ChatLastReplyVersionSchema.safeParse(header("x-matrix-chat-current-action"));
  return lastReply.success && lastFailure.success && currentAction.success
    ? { lastReply: lastReply.data, lastFailure: lastFailure.data, currentAction: currentAction.data } : undefined;
}

export function projectChatNavigationWire<T extends { items: readonly object[] }>(value: T, versions: ChatNavigationWireVersions): T {
  const snapshot = projectChatLastFailure(projectChatLastReply(value, versions.lastReply), versions.lastFailure);
  return versions.currentAction === "1" ? snapshot : omitNavigationItemField(snapshot, "currentAction");
}

export const ChatImportSourceVersionSchema = z.enum(["0", "1"]).default("0");

/** Immutable provenance is opt-in because released v1 clients use strict schemas. */
export function projectChatImportSource<T>(value: T, version: "0" | "1"): T {
  if (version === "1") return value;
  function project(input: unknown, depth: number): unknown {
    if (depth > 4 || input === null || typeof input !== "object") return input;
    if (Array.isArray(input)) return input.map(item => project(item, depth + 1));
    const result = { ...input } as Record<string, unknown>;
    if (result.chat && typeof result.chat === "object") delete result.importSource;
    for (const key of ["record", "items", "content"]) {
      if (key in result) result[key] = project(result[key], depth + 1);
    }
    return result;
  }
  return project(value, 0) as T;
}

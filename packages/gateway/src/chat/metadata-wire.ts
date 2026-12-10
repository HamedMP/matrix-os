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

export const ChatLastReplyVersionSchema = z.enum(["0", "1"]).default("0");

/** The agent's last reply time on navigation items is opt-in (`X-Matrix-Chat-Last-Reply: 1`): released clients parse strictly. */
export function projectChatLastReply<T extends { items: readonly object[] }>(value: T, version: "0" | "1"): T {
  if (version === "1") return value;
  return { ...value, items: value.items.map(item => {
    if (!("lastReplyAt" in item)) return item;
    const { lastReplyAt: _lastReplyAt, ...rest } = item as Record<string, unknown>;
    return rest;
  }) };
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

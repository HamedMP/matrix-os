import { z } from "zod";

import { ComputerId, SessionId } from "./ids.ts";

export const AgentId = z.enum([
  "claude",
  "codex",
  "antigravity",
  "pi",
  "opencode",
  "omp",
  "cursor",
  "kiro",
  "muse",
  "gemini",
  "copilot",
  "grok",
  "kimi",
  "qwen",
  "droid",
  "devin",
  "amp",
  "cline",
  "kilo",
  "qodercli",
  "hermes",
  "letta",
  "mastracode",
  "maki",
  "pig",
  "dsh-tui",
  "goose",
  "crush",
  "command-code",
  "prime-agent",
  "ollama",
]);
export type AgentId = z.infer<typeof AgentId>;

export const AgentInstallation = z.discriminatedUnion("installed", [
  z.strictObject({ id: AgentId, installed: z.literal(true), version: z.string().min(1).max(160).nullable() }),
  z.strictObject({ id: AgentId, installed: z.literal(false), version: z.null() }),
]);
export type AgentInstallation = z.infer<typeof AgentInstallation>;

export const ListAgents = z.strictObject({ computerId: ComputerId });
export const AgentInstallations = z
  .array(AgentInstallation)
  .max(AgentId.options.length)
  .refine((items) => new Set(items.map(({ id }) => id)).size === items.length, "Each agent can appear only once");

export const SessionChildKind = z.enum(["agent", "shell", "process"]);
export type SessionChildKind = z.infer<typeof SessionChildKind>;

export const StartedAt = z.union([
  z.iso.datetime(),
  z
    .int()
    .min(0)
    .max(253402300799999)
    .transform((ms) => new Date(ms).toISOString()),
]);

export const SessionTreeFields = {
  parentId: SessionId.nullable().optional(),
  childKind: SessionChildKind.nullable().optional(),
  name: z.string().max(120).nullable().optional(),
  startedAt: StartedAt.nullable().optional(),
};

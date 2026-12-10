import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";

/**
 * Copy resume command (Figma L10.2, WS-5 for WS-4's agent-session rows): the native harness
 * session behind one agent session, the exact command that reopens it and the folder to run it in.
 *
 * `sessionRef` is the row's own reference: `terminal:<workspaceId>:<tabId>` for a terminal agent
 * (the same form `agents.sessionControl` takes) or `chat:<chatId>/<runId>` for a Chat run. A
 * terminal reference must carry the pane incarnation the row showed, so a reused tab never answers
 * with another session's id; a Chat reference takes none.
 *
 * `available: false` is an answer, not an error: the menu item is hidden. Gateway-built commands
 * only; `cwd` is owner-home relative like `TerminalTab.cwd` ("" is the home folder itself).
 */
const TERMINAL_SESSION_REF = /^terminal:tws_[0-9a-f]{32}:tt_[0-9a-f]{32}$/;
const CHAT_SESSION_REF = /^chat:chat_[A-Za-z0-9_-]{1,128}\/run_[A-Za-z0-9_-]{1,128}$/;

export const AGENT_RESUME_HARNESSES = ["claude", "codex", "opencode", "pi"] as const;
export const AGENT_RESUME_UNAVAILABLE_REASONS = ["no_native_session", "harness_unsupported", "not_found", "incarnation_mismatch"] as const;

export const AgentSessionRefSchema = z.string().max(300)
  .refine((value) => TERMINAL_SESSION_REF.test(value) || CHAT_SESSION_REF.test(value), { message: "Invalid session reference" });

export const AgentResumeCommandRequestSchema = z.strictObject({
  sessionRef: AgentSessionRefSchema,
  incarnation: z.string().regex(/^ti_[a-f0-9]{32}$/).optional(),
}).superRefine((input, context) => {
  const terminal = input.sessionRef.startsWith("terminal:");
  if (terminal && input.incarnation === undefined) {
    context.addIssue({ code: "custom", path: ["incarnation"], message: "A terminal session needs the pane incarnation" });
  }
  if (!terminal && input.incarnation !== undefined) {
    context.addIssue({ code: "custom", path: ["incarnation"], message: "A Chat session takes no incarnation" });
  }
});
export type AgentResumeCommandRequest = z.infer<typeof AgentResumeCommandRequestSchema>;

const OwnerRelativeCwdSchema = z.string().max(4096)
  .refine((value) => !value.startsWith("/") && !value.includes("\0") && !value.includes("\\"), { message: "cwd must be owner-home relative" })
  .refine((value) => value === "" || value.split("/").every((part) => part !== "" && part !== "." && part !== ".."), { message: "cwd cannot contain traversal" });

export const AgentResumeCommandResultSchema = z.discriminatedUnion("available", [
  z.strictObject({
    available: z.literal(true),
    harness: z.enum(AGENT_RESUME_HARNESSES),
    sessionId: z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
    command: z.string().min(1).max(256).regex(/^[\x20-\x7e]+$/),
    cwd: OwnerRelativeCwdSchema,
  }),
  z.strictObject({
    available: z.literal(false),
    reason: z.enum(AGENT_RESUME_UNAVAILABLE_REASONS),
  }),
]);
export type AgentResumeCommandResult = z.infer<typeof AgentResumeCommandResultSchema>;

// `agents.read` is the existing core scope for reading agents on this computer; a resume command
// reads one agent session and runs nothing. No new scope.
export const SCOPES = {} as const satisfies Record<string, AppOsScopeDefinition>;

export const OPERATIONS = {
  "agents.sessions.resumeCommand": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "agents.read",
    input: AgentResumeCommandRequestSchema,
    output: AgentResumeCommandResultSchema,
  },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

// The owner's Studio hosts and the owner's own access tokens; never an app or a view, whose
// callers are refused again in the handler.
export const BINDINGS = {
  "agents.sessions.resumeCommand": { title: "Show the command that resumes an agent session", stability: "beta", grantableTo: ["token"], http: true },
} as const satisfies Record<string, PublicApiBinding>;

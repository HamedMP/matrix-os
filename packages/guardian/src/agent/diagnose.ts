import { query } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod/v4";
import { GUARDIAN_MEMORY_NOTES_MAX_BYTES } from "../migrations.js";
import type { GuardianSignal } from "../signals.js";
import { buildDiagnosisPrompt, DIAGNOSIS_SYSTEM_PROMPT } from "./prompt.js";
import { assertSafeUserMessage } from "./safe-message.js";
import { createGuardianMcpServer, GUARDIAN_MCP_SERVER_NAME, type GuardianToolHandlers, type GuardianToolUser } from "./tools.js";

// Per-user diagnosis: one Agent SDK run (V1 query() with resume) over a stuck
// user's journey, signals and notes, with only the four read-only Guardian
// tools. Spend is reserved and settled by the caller from costUsd.

export type QueryFn = typeof query;

export const KNOWN_CLASS_MODEL = "claude-haiku-5-5";
export const UNKNOWN_CLASS_MODEL = "claude-opus-5-5";
export const DIAGNOSIS_TIMEOUT_MS = 60_000;
const DIAGNOSIS_MAX_CHARS = 2000;
export const DEFAULT_MAX_RUN_USD = 0.5;
export const KNOWN_CLASS_MAX_RUN_USD = 0.1;
/** Resumes of one session before a fresh one starts; each resume replays the whole transcript. */
export const MAX_SESSION_RESUMES = 5;
const MAX_TURNS = 12;

export const GUARDIAN_TOOL_NAMES = ["journey_snapshot", "posthog_events", "cloud_logs", "loki_logs"]
  .map(name => `mcp__${GUARDIAN_MCP_SERVER_NAME}__${name}`);
const ALLOWED_TOOLS = new Set(GUARDIAN_TOOL_NAMES);
const DISALLOWED_TOOLS = [
  "Bash", "Write", "Edit", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch", "Read", "Glob", "Grep", "Task", "Agent", "Skill",
];

export interface DiagnoseInput {
  user: GuardianToolUser;
  signals: GuardianSignal[];
  memory: { notes: string; sessionId: string | null; resumeCount: number };
  knownClass: boolean;
}

export interface DiagnoseResult {
  diagnosis: string;
  confidence: number;
  userMessage: string | null;
  /** Notes to save; the unchanged input notes when the run is unavailable. */
  memoryUpdate: string;
  /** SDK-reported cost of this run in USD; 0 when no result message arrived. */
  costUsd: number;
  /** Session to resume next time; null when unavailable, so a broken session is not resumed again. */
  sessionId: string | null;
  /** Times sessionId has been resumed; 0 for a fresh or dropped session. Persist with the notes. */
  resumeCount: number;
}

export interface DiagnoseDeps {
  tools: GuardianToolHandlers;
  query?: QueryFn;
  timeoutMs?: number;
  /** Defaults to process.env.ANTHROPIC_API_KEY. */
  apiKey?: string;
  cwd?: string;
  /** Per-run spend cap in USD (GUARDIAN_MAX_RUN_USD); haiku runs use at most $0.10. */
  maxRunUsd?: number;
}

const DiagnosisOutputSchema = z.object({
  diagnosis: z.string().trim().min(1),
  confidence: z.number().min(0).max(1),
  userMessage: z.string().nullable(),
  memoryUpdate: z.string(),
});

const OUTPUT_JSON_SCHEMA = z.toJSONSchema(DiagnosisOutputSchema) as Record<string, unknown>;

class DiagnosisUnavailable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = reason;
  }
}

/** Truncates to at most maxBytes of UTF-8 without splitting a character. */
function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  let out = "";
  let bytes = 0;
  for (const char of value) {
    const size = Buffer.byteLength(char, "utf8");
    if (bytes + size > maxBytes) break;
    out += char;
    bytes += size;
  }
  return out;
}

function parseOutput(structured: unknown, text: unknown): z.infer<typeof DiagnosisOutputSchema> {
  let candidate = structured;
  if (candidate === undefined || candidate === null) {
    if (typeof text !== "string") throw new DiagnosisUnavailable("MalformedOutput");
    const unfenced = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    try {
      candidate = JSON.parse(unfenced);
    } catch (err: unknown) {
      if (err instanceof SyntaxError) throw new DiagnosisUnavailable("MalformedOutput");
      throw err;
    }
  }
  const parsed = DiagnosisOutputSchema.safeParse(candidate);
  if (!parsed.success) throw new DiagnosisUnavailable("MalformedOutput");
  return parsed.data;
}

function subprocessEnv(apiKey: string | undefined): Record<string, string | undefined> {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    ANTHROPIC_API_KEY: apiKey ?? process.env.ANTHROPIC_API_KEY,
    CLAUDE_AGENT_SDK_CLIENT_APP: "matrix-guardian/0.0.1",
  };
}

const denyUnlisted = async (input: unknown) => {
  const name = (input as { tool_name?: unknown }).tool_name;
  if (typeof name === "string" && ALLOWED_TOOLS.has(name)) return {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse" as const,
      permissionDecision: "deny" as const,
      permissionDecisionReason: "Only the Guardian read-only tools are available.",
    },
  };
};

export async function diagnose(input: DiagnoseInput, deps: DiagnoseDeps): Promise<DiagnoseResult> {
  const queryFn = deps.query ?? query;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? DIAGNOSIS_TIMEOUT_MS);
  let costUsd = 0;
  const unavailable = (reason: string): DiagnoseResult => {
    console.warn("[guardian] diagnosis unavailable:", reason);
    return { diagnosis: "unavailable", confidence: 0, userMessage: null, memoryUpdate: input.memory.notes, costUsd, sessionId: null, resumeCount: 0 };
  };

  const resume = input.memory.sessionId !== null && input.memory.resumeCount < MAX_SESSION_RESUMES
    ? input.memory.sessionId
    : undefined;
  const maxRunUsd = deps.maxRunUsd ?? DEFAULT_MAX_RUN_USD;
  let response: ReturnType<QueryFn> | undefined;
  try {
    response = queryFn({
      prompt: buildDiagnosisPrompt({
        phase: input.user.journey.phase,
        knownClass: input.knownClass,
        signals: input.signals,
        memoryNotes: input.memory.notes,
      }),
      options: {
        model: input.knownClass ? KNOWN_CLASS_MODEL : UNKNOWN_CLASS_MODEL,
        resume,
        maxBudgetUsd: input.knownClass ? Math.min(maxRunUsd, KNOWN_CLASS_MAX_RUN_USD) : maxRunUsd,
        abortController: controller,
        cwd: deps.cwd,
        env: subprocessEnv(deps.apiKey),
        systemPrompt: DIAGNOSIS_SYSTEM_PROMPT,
        tools: [],
        disallowedTools: DISALLOWED_TOOLS,
        mcpServers: { [GUARDIAN_MCP_SERVER_NAME]: createGuardianMcpServer(deps.tools) },
        strictMcpConfig: true,
        settingSources: [],
        permissionMode: "default",
        canUseTool: async toolName => ALLOWED_TOOLS.has(toolName)
          ? { behavior: "allow" as const }
          : { behavior: "deny" as const, message: "Only the Guardian read-only tools are available." },
        hooks: { PreToolUse: [{ hooks: [denyUnlisted] }] },
        maxTurns: MAX_TURNS,
        outputFormat: { type: "json_schema", schema: OUTPUT_JSON_SCHEMA },
      },
    });
    for await (const message of response) {
      if (message.type !== "result") continue;
      if (typeof message.total_cost_usd === "number" && Number.isFinite(message.total_cost_usd)) costUsd = message.total_cost_usd;
      if (message.subtype !== "success" || message.is_error) throw new DiagnosisUnavailable("ResultError");
      const output = parseOutput(message.structured_output, message.result);
      const userMessage = output.userMessage === null ? null : assertSafeUserMessage(output.userMessage);
      return {
        diagnosis: output.diagnosis.slice(0, DIAGNOSIS_MAX_CHARS),
        confidence: output.confidence,
        userMessage,
        memoryUpdate: truncateUtf8(output.memoryUpdate, GUARDIAN_MEMORY_NOTES_MAX_BYTES),
        costUsd,
        sessionId: typeof message.session_id === "string" ? message.session_id : null,
        resumeCount: resume === undefined ? 0 : input.memory.resumeCount + 1,
      };
    }
    return unavailable(controller.signal.aborted ? "TimeoutError" : "NoResult");
  } catch (err: unknown) {
    if (controller.signal.aborted) return unavailable("TimeoutError");
    return unavailable(err instanceof Error ? err.name : "UnknownError");
  } finally {
    clearTimeout(timer);
    response?.close();
  }
}

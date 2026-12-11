import type { CanonicalChatApprovalDecision } from "#canonical-chat";
import type { CanonicalProviderDriverKind } from "#canonical-chat-primitives";

export const SUPERVISED_TOOL_APPROVAL_TTL_MS = 10 * 60_000;

type Risk = "low" | "medium" | "high";

interface ToolCopy {
  title: string;
  /** Studio's verb phrase after the agent's name (Figma 4.2): "claude wants to run a command". */
  ask: string;
  noun: string;
  summary: string;
  expired: string;
  risk: Risk;
}

const WEB_SEARCH: ToolCopy = {
  title: "Search the web",
  ask: "search the web",
  noun: "Web search",
  summary: "Matrix wants to search the web and read a few pages to write your brief. Nothing is sent or changed.",
  expired: "No answer within 10 minutes, so nothing was searched.",
  risk: "low",
};
const WEB_PAGE: ToolCopy = {
  title: "Open a web page",
  ask: "open a web page",
  noun: "Web page",
  summary: "Matrix wants to open a web page and read it. Nothing is sent or changed.",
  expired: "No answer within 10 minutes, so the page was not opened.",
  risk: "low",
};
const COMMAND: ToolCopy = {
  title: "Run a command",
  ask: "run a command",
  noun: "Command",
  summary: "Matrix wants to run a command on your computer. Nothing runs until you allow it.",
  expired: "No answer within 10 minutes, so the command was not run.",
  risk: "high",
};
const READ_FILE: ToolCopy = {
  title: "Read a file",
  ask: "read a file",
  noun: "File read",
  summary: "Matrix wants to read a file. Nothing is changed.",
  expired: "No answer within 10 minutes, so the file was not read.",
  risk: "medium",
};
const UPDATE_FILE: ToolCopy = {
  title: "Update a file",
  ask: "update a file",
  noun: "File update",
  summary: "Matrix wants to update a file. Nothing is changed until you allow it.",
  expired: "No answer within 10 minutes, so the file was not changed.",
  risk: "high",
};
const SEARCH_FILES: ToolCopy = {
  title: "Search files",
  ask: "search files",
  noun: "File search",
  summary: "Matrix wants to search files. Nothing is sent or changed.",
  expired: "No answer within 10 minutes, so files were not searched.",
  risk: "low",
};
const DELEGATED: ToolCopy = {
  title: "Delegated task",
  ask: "start a delegated task",
  noun: "Delegated task",
  summary: "Matrix wants to start a delegated task. Nothing starts until you allow it.",
  expired: "No answer within 10 minutes, so the task was not started.",
  risk: "medium",
};
const REVIEW: ToolCopy = {
  title: "Review this tool request",
  ask: "use a tool",
  noun: "Tool",
  summary: "Matrix wants to use a tool. Nothing is sent or changed until you allow it.",
  expired: "No answer within 10 minutes, so the tool was not used.",
  risk: "high",
};

const TOOLS = [WEB_SEARCH, WEB_PAGE, COMMAND, READ_FILE, UPDATE_FILE, SEARCH_FILES, DELEGATED, REVIEW];
const BY_NAME: Record<string, ToolCopy> = {
  WebSearch: WEB_SEARCH,
  web_search: WEB_SEARCH,
  WebFetch: WEB_PAGE,
  web_fetch: WEB_PAGE,
  Bash: COMMAND,
  Shell: COMMAND,
  Read: READ_FILE,
  Edit: UPDATE_FILE,
  MultiEdit: UPDATE_FILE,
  Write: UPDATE_FILE,
  NotebookEdit: UPDATE_FILE,
  Grep: SEARCH_FILES,
  Glob: SEARCH_FILES,
  Task: DELEGATED,
  Agent: DELEGATED,
};

/** Owner-facing copy for one Claude built-in tool. The internal tool id stays off the card. */
export function supervisedToolApprovalCopy(toolName: string): ToolCopy {
  return BY_NAME[toolName] ?? REVIEW;
}

export interface SupervisedToolApprovalSource {
  title: string;
  description?: string;
  pending: boolean;
  decision?: CanonicalChatApprovalDecision;
  reason?: "expired";
  allowedDecisions: readonly CanonicalChatApprovalDecision[];
}

export type SupervisedToolApproval =
  | {
    kind: "waiting";
    title: string;
    summary: string;
    details?: string;
    bar: string;
    /** The tool's verb phrase for Studio's "<agent> wants to …" title. */
    ask: string;
    /** The request's subject (command, path, query, URL) as the gateway bounded and sanitized it for the title. */
    subject?: string;
    allowOnce: boolean;
    /** "Approve for this chat": only when the request lists `approve_for_session` (Claude built-ins and integrations don't). */
    allowForChat: boolean;
    decline: boolean;
  }
  | { kind: "allowed"; line: string }
  | { kind: "declined"; line: string }
  | { kind: "expired"; title: string; summary: string }
  | { kind: "cancelled"; line: string };

function matchTool(title: string): ToolCopy | undefined {
  return TOOLS.find((tool) => title === tool.title || title.startsWith(`${tool.title} · `));
}

/**
 * The subject the gateway put in the title as `<tool title> · “<subject>”`. The gateway already bounded it (80
 * characters, one line) and dropped secret-looking text, so this only takes it back out; nothing new is shown.
 */
function subjectFor(tool: ToolCopy, title: string): string | undefined {
  const prefix = `${tool.title} · “`;
  if (!title.startsWith(prefix) || !title.endsWith("”")) return undefined;
  const subject = title.slice(prefix.length, -1).trim();
  return subject.length > 0 ? subject : undefined;
}

const HARNESS_NAMES: Partial<Record<CanonicalProviderDriverKind, string>> = {
  claude_code: "claude", codex: "codex", opencode: "opencode", pi: "pi", hermes: "hermes", openclaw: "openclaw",
};

/**
 * The agent named in Studio's approval title, lower-case as Studio lists harnesses ("claude wants to run a command").
 * Matrix-run routes and an unknown harness say "Matrix".
 */
export function supervisedToolHarnessName(driverKind: CanonicalProviderDriverKind | null | undefined): string {
  return (driverKind ? HARNESS_NAMES[driverKind] : undefined) ?? "Matrix";
}

function detailsFor(tool: ToolCopy, description: string | undefined): string | undefined {
  if (!description || description === tool.summary) return undefined;
  const split = description.startsWith(`${tool.summary}\n\n`)
    ? description.slice(tool.summary.length + 2).trim()
    : description.trim();
  return split.length > 0 ? split : undefined;
}

/**
 * Composer text that asks Claude to retry an expired tool request; the owner still sends it.
 * Uses only the fixed tool name: the request subject is agent-written and must not become owner-authored text.
 */
export function supervisedToolRetryPrompt(title: string): string {
  const tool = matchTool(title);
  return tool ? `Try again: ${tool.title}` : "Try again";
}

/** Composer text after Try again: unsent text is kept, with the retry prompt added after it once. */
export function supervisedToolRetryDraft(current: string, prompt: string): string {
  const kept = current.trimEnd();
  if (!kept.trim()) return prompt;
  if (kept.endsWith(prompt)) return kept;
  return `${kept}\n\n${prompt}`;
}

/**
 * The agent-written subject of a waiting request (the command, path or query after "<tool> · "), without its
 * quotes, for Figma 3b.4's mono line under the tool name. Undefined when the title carries no subject.
 */
export function supervisedToolApprovalSubject(approval: Extract<SupervisedToolApproval, { kind: "waiting" }>): string | undefined {
  const prefix = `${approval.bar} · `;
  if (!approval.title.startsWith(prefix)) return undefined;
  const subject = approval.title.slice(prefix.length).trim().replace(/^["“”']+|["“”']+$/g, "").trim();
  return subject || undefined;
}

/**
 * The approval card's "in <project> · <computer>" caption (Figma 4.2). Without a project the run is "on <computer>";
 * unknown parts are dropped, none gives no caption.
 */
export function supervisedToolApprovalContext(project: string | null | undefined, computer: string | null | undefined): string | undefined {
  const where = project?.trim();
  const on = computer?.trim();
  if (where) return on ? `in ${where} · ${on}` : `in ${where}`;
  return on ? `on ${on}` : undefined;
}

/** The Desktop tool-approval card, or null when this approval is some other request. */
export function supervisedToolApproval(source: SupervisedToolApprovalSource): SupervisedToolApproval | null {
  const tool = matchTool(source.title);
  if (!tool) return null;
  if (source.pending) {
    const details = detailsFor(tool, source.description);
    const subject = subjectFor(tool, source.title);
    return {
      kind: "waiting",
      title: source.title,
      summary: tool.summary,
      ...(details ? { details } : {}),
      bar: tool.title,
      ask: tool.ask,
      ...(subject ? { subject } : {}),
      allowOnce: source.allowedDecisions.includes("approve"),
      allowForChat: source.allowedDecisions.includes("approve_for_session"),
      decline: source.allowedDecisions.includes("decline"),
    };
  }
  if (source.reason === "expired") {
    return { kind: "expired", title: source.title, summary: tool.expired };
  }
  if (source.decision === "approve") return { kind: "allowed", line: `${tool.noun} allowed` };
  if (source.decision === "approve_for_session") return { kind: "allowed", line: `${tool.noun} allowed for this chat` };
  if (source.decision === "decline") return { kind: "declined", line: `${tool.noun} not allowed` };
  if (source.decision === "cancel") return { kind: "cancelled", line: `${tool.noun} was not used` };
  // The run ended (Stop, crash, restart) while this still waited: settle it, never "waiting" beside "ended".
  return { kind: "cancelled", line: `Stopped before you decided · ${tool.noun} not run` };
}

// One terminal agent status model for every surface (spec 2772 agent-status.md):
// facts from herdr-core (OSC 7501 reports, foreground process, turns, parents),
// agent integrations and the screen-manifest fallback go in; one status, its
// explanation and the agent tree come out. Precedence, the "done while unseen"
// rule and the urgency order follow Herdr (herdrdev/herdr, herdr-app;
// Apache-2.0, see NOTICE).
//
// Consumed as raw TS source by plain Node: import only from packages, never
// from "./module.js" siblings.
import { z } from "zod/v4";
import { StudioSpaceRepoKeySchema } from "#studio/spaces";

/** An observed folder on the terminal's own computer. Empty means owner home. */
export const TerminalFolderPathSchema = z.string().max(1024)
  .refine((path) => path === "" || path.split("/").every((part) => part !== "" && part !== "." && part !== ".."))
  .refine((path) => !/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\\]/u.test(path));

export const TerminalFolderSampleSchema = z.strictObject({
  cwd: TerminalFolderPathSchema,
  incarnation: z.string().regex(/^ti_[a-f0-9]{32}$/),
});
export const TerminalCurrentFolderSchema = TerminalFolderSampleSchema.extend({
  updatedAt: z.iso.datetime(),
});
export type TerminalCurrentFolder = z.infer<typeof TerminalCurrentFolderSchema>;

/** What surfaces draw; a subset of Studio's status kinds. */
export type TerminalAgentStatusKind = "working" | "needs-you" | "failed" | "done" | "idle";
export type TerminalAgentSource = "exit" | "osc7501" | "integration" | "screen" | "process" | "none";
/** Why a terminal needs you. `limit`: an account-limit screen (an observation, not attested). */
export type TerminalAgentBlockKind = "permission" | "question" | "auth" | "limit";

/** An account-limit screen the agent's last message shows (limit producer). */
export interface TerminalAgentLimit {
  window: "5h" | "week" | "unknown";
  resetsAt: string | null;
  line?: string | null;
  observedAtMs?: number | null;
}

/** One OSC 7501 record, as herdr-core stores it (words are the program's own). */
export interface ProgramStatusReport {
  state: string;
  kind?: string | null;
  app?: string | null;
  title?: string | null;
  msg?: string | null;
  progress?: number | null;
  /** When the core recorded it; null when the core gave no time (never replaced with now). */
  atMs: number | null;
}

export interface IntegrationStatusReport {
  /** Who reported, e.g. "matrix:pi". */
  source: string;
  agent: string;
  state: string;
  atMs: number | null;
  /** Reports every turn start, end and block (Herdr's full-lifecycle hook authority). */
  fullLifecycle: boolean;
}

export interface ScreenDetection {
  agent: string;
  state: "idle" | "working" | "blocked" | "unknown";
  ruleId: string;
  priority: number;
  visibleBlocker: boolean;
}

export interface ForegroundProcess {
  pid?: number | null;
  name: string;
  argv?: readonly string[] | null;
  cwd?: string | null;
  /** The agent, when the computer already identified it from argv (argv never leaves the computer). */
  agent?: string | null;
}

export interface TerminalAgentFacts {
  report?: ProgramStatusReport | null;
  records?: Readonly<Record<string, ProgramStatusReport>> | null;
  integration?: IntegrationStatusReport | null;
  screen?: ScreenDetection | null;
  foreground?: ForegroundProcess | null;
  /** The terminal's own folder, when the foreground's is unknown. */
  cwd?: string | null;
  /** herdr-core `turn` and the label `herdr.seen`. */
  turn?: number | null;
  seenTurn?: number | null;
  finished?: boolean;
  exitCode?: number | null;
  finishedAtMs?: number | null;
  /** Someone looked at the terminal after it exited. */
  finishedSeen?: boolean;
  /** An agent Matrix started it as (label `matrix.agent`). */
  agentLabel?: string | null;
  /** When these facts were last read from the computer; drives `stale`. */
  observedAtMs?: number | null;
  limit?: TerminalAgentLimit | null;
}

export interface TerminalAgentRecord {
  id: string;
  agent: string | null;
  status: TerminalAgentStatusKind;
  title: string | null;
}

export interface TerminalAgentStatus {
  agent: string | null;
  /** The non-shell foreground program, if any: ⌘W asks only then. */
  program: { name: string; pid: number | null } | null;
  cwd: string | null;
  status: TerminalAgentStatusKind;
  kind?: TerminalAgentBlockKind;
  /** Set with kind `limit`: when the agent says the limit resets (the UI offers another account). */
  limit?: { window: TerminalAgentLimit["window"]; resetsAt: string | null };
  activity: string | null;
  source: TerminalAgentSource;
  reportedAt: number | null;
  observedAt: number | null;
  stale: boolean;
  explain: string[];
  records: TerminalAgentRecord[];
}

export const TERMINAL_AGENT_STALE_MS = 10_000;
export const TERMINAL_AGENT_MAX_RECORDS = 64;
const MAX_ACTIVITY = 200;
const MAX_EXPLAIN_LINE = 160;
const MAX_TEXT = 120;

/** Herdr's urgency order, with error ranked as stuck: needs-you > failed > done > working > idle. */
export const TERMINAL_AGENT_STATUS_PRIORITY: Readonly<Record<TerminalAgentStatusKind, number>> = {
  "needs-you": 4, failed: 3, done: 2, working: 1, idle: 0,
};

// Herdr's agent lookup (src/detect/mod.rs lookup_agent), with Matrix's ids.
const AGENT_NAMES: Readonly<Record<string, string>> = {
  pi: "pi",
  claude: "claude", "claude-code": "claude",
  codex: "codex",
  gemini: "gemini",
  cursor: "cursor", "cursor-agent": "cursor",
  devin: "devin", "devin-cli": "devin", "devin cli": "devin",
  agy: "antigravity", antigravity: "antigravity", "antigravity-cli": "antigravity",
  cline: "cline", ".cline": "cline",
  omp: "omp", "oh-my-pi": "omp",
  mastracode: "mastracode", "mastra-code": "mastracode", "mastra code": "mastracode",
  opencode: "opencode", opencode2: "opencode", "open-code": "opencode",
  copilot: "copilot", "github-copilot": "copilot", ghcs: "copilot",
  kimi: "kimi", "kimi-code": "kimi", "kimi code": "kimi", kimicodecli: "kimi",
  kiro: "kiro", "kiro-cli": "kiro",
  droid: "droid",
  amp: "amp", "amp-local": "amp",
  grok: "grok", "grok-build": "grok",
  hermes: "hermes", "hermes-agent": "hermes",
  kilo: "kilo", "kilo-code": "kilo", "kilo code": "kilo",
  qodercli: "qodercli", qoderclicn: "qodercli", qoder: "qodercli", qodercn: "qodercli",
  qwen: "qwen", "qwen-code": "qwen", "qwen code": "qwen",
  letta: "letta", "letta-code": "letta", "letta code": "letta",
  maki: "maki",
  muse: "muse", "muse-code": "muse", "muse-cli": "muse",
};
const RUNTIMES = new Set(["node", "bun", "deno", "python", "python3", "npx", "bunx", "pnpm", "tsx"]);
const SHELLS = new Set(["sh", "bash", "zsh", "fish", "nu", "dash", "ksh", "tcsh", "csh", "login", "pwsh", "powershell", "xonsh", "elvish", "-bash", "-zsh", "-sh", "-fish"]);
const STRIP_EXTENSION = /\.(?:m?js|cjs|ts|py|exe)$/i;

function basename(value: string): string {
  const parts = value.split(/[\\/]/);
  return parts[parts.length - 1] ?? value;
}

/** The canonical agent id for a process name, path or 7501 app; null for anything else. */
export function identifyAgent(nameOrPath: string | null | undefined): string | null {
  if (!nameOrPath) return null;
  const name = basename(nameOrPath.trim()).toLowerCase();
  if (Object.hasOwn(AGENT_NAMES, name)) return AGENT_NAMES[name]!;
  const bare = name.replace(STRIP_EXTENSION, "");
  if (Object.hasOwn(AGENT_NAMES, bare)) return AGENT_NAMES[bare]!;
  // Muse's launcher execs `muse-bin-<version>`.
  if (/^muse-bin-[0-9]/.test(name)) return "muse";
  return null;
}

/** An agent run through a runtime (`node …/@openai/codex/bin/codex.js`): its script or package names it. */
function agentFromArgv(argv: readonly string[] | null | undefined): string | null {
  if (!argv || argv.length === 0) return null;
  const direct = identifyAgent(argv[0]);
  if (direct) return direct;
  if (!RUNTIMES.has(basename(argv[0] ?? "").toLowerCase())) return null;
  const script = argv.slice(1, 4).find((arg) => !arg.startsWith("-"));
  if (!script) return null;
  const parts = script.split(/[\\/]/).filter(Boolean);
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const agent = identifyAgent(parts[index]);
    if (agent) return agent;
  }
  return null;
}

function agentOfForeground(foreground: ForegroundProcess | null | undefined): string | null {
  if (!foreground) return null;
  return identifyAgent(foreground.agent) ?? identifyAgent(foreground.name) ?? agentFromArgv(foreground.argv);
}

function isShell(name: string): boolean {
  return SHELLS.has(basename(name).toLowerCase());
}

function clean(value: string | null | undefined, max: number): string | null {
  if (!value) return null;
  // Control characters and bidi overrides never reach a surface.
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function word(state: string | null | undefined): string {
  return (clean(state, 16) ?? "unknown").toLowerCase();
}

/** A program's own state word, as a surface status; `done` is decided separately. */
function kindOf(state: string): TerminalAgentStatusKind {
  switch (state) {
    case "working": return "working";
    case "blocked": return "needs-you";
    case "error": return "failed";
    case "done": return "done";
    default: return "idle";
  }
}

function blockKind(kind: string | null | undefined): TerminalAgentBlockKind | undefined {
  return kind === "permission" || kind === "question" || kind === "auth" ? kind : undefined;
}

function age(atMs: number | null | undefined, nowMs: number): string {
  if (atMs == null || !Number.isFinite(atMs)) return "time unknown";
  const seconds = Math.max(0, Math.round((nowMs - atMs) / 1000));
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3_600) return `${Math.round(seconds / 60)} min ago`;
  return `${Math.round(seconds / 3_600)} h ago`;
}

function line(text: string): string {
  return clean(text, MAX_EXPLAIN_LINE) ?? "";
}

/**
 * `done` is a turn that ended while nobody was looking (herdr-app): with a
 * known seen turn, idle or done becomes done only while `turn > seenTurn`.
 */
function projectDone(status: TerminalAgentStatusKind, facts: TerminalAgentFacts, explain: string[]): TerminalAgentStatusKind {
  if (status !== "idle" && status !== "done") return status;
  const { turn, seenTurn } = facts;
  if (turn == null || seenTurn == null) return status;
  if (turn > seenTurn) {
    explain.push(line(`turn ${turn} not seen yet → done`));
    return "done";
  }
  explain.push(line(`turn ${turn} seen → idle`));
  return "idle";
}

function recordsOf(facts: TerminalAgentFacts): TerminalAgentRecord[] {
  if (!facts.records) return [];
  return Object.entries(facts.records)
    .filter(([, record]) => word(record.state) !== "clear")
    .slice(0, TERMINAL_AGENT_MAX_RECORDS)
    .map(([id, record]) => ({
      id: clean(id, 64) ?? "?",
      agent: identifyAgent(record.app),
      status: kindOf(word(record.state)),
      title: clean(record.title, MAX_TEXT),
    }));
}

/**
 * When the agent last replied (attention "until the agent replies", fid-shell): the core's time of its last
 * non-working report (a turn end, a question, a limit, an exit). Null while it works and when the core gave no time;
 * never the read clock (D58). herdr-core stamps `status_ms` when the status changes, so a reply is dated once.
 */
export function terminalAgentReplyAt(status: Pick<TerminalAgentStatus, "status" | "reportedAt">): number | null {
  return status.status === "working" ? null : status.reportedAt;
}

export function resolveTerminalAgentStatus(facts: TerminalAgentFacts, options: { nowMs: number }): TerminalAgentStatus {
  const { nowMs } = options;
  const explain: string[] = [];
  const foreground = facts.finished ? null : facts.foreground ?? null;
  const foregroundAgent = agentOfForeground(foreground);
  const program = foreground && !isShell(foreground.name)
    ? { name: clean(basename(foreground.name), 64) ?? "program", pid: foreground.pid ?? null }
    : null;
  const cwd = clean(foreground?.cwd ?? facts.cwd ?? null, 4_096);
  const observedAt = facts.observedAtMs ?? null;
  const stale = observedAt != null && nowMs - observedAt > TERMINAL_AGENT_STALE_MS;
  const base = { program, cwd, observedAt, stale, records: recordsOf(facts) };
  const report = facts.report && word(facts.report.state) !== "clear" ? facts.report : null;

  // 1. Exit.
  if (facts.finished) {
    const code = facts.exitCode ?? 0;
    let status: TerminalAgentStatusKind = code === 0 ? "done" : "failed";
    explain.push(line(`exited with code ${code} → ${status}`));
    if (status === "done" && facts.finishedSeen) {
      status = "idle";
      explain.push("exit seen → idle");
    }
    return {
      ...base, agent: identifyAgent(report?.app) ?? identifyAgent(facts.agentLabel), status, activity: null,
      source: "exit", reportedAt: facts.finishedAtMs ?? null, explain,
    };
  }

  // 1b. An account-limit screen while the agent is stopped: it needs you (observation only;
  // the screen cannot attest the account or model, so nothing resumes on its own).
  if (facts.limit && word(report?.state) !== "working") {
    const limit = facts.limit;
    explain.push(line(`limit screen: ${limit.window}, resets ${limit.resetsAt ?? "time unknown"} → needs-you (observation)`));
    if (report) explain.push(line(`7501 ${word(report.state)} from ${clean(report.app, 32) ?? "program"} skipped: limit screen`));
    return {
      ...base,
      agent: identifyAgent(report?.app) ?? identifyAgent(facts.agentLabel) ?? foregroundAgent,
      status: "needs-you", kind: "limit",
      limit: { window: limit.window, resetsAt: limit.resetsAt },
      activity: clean(limit.line, MAX_ACTIVITY),
      source: "screen", reportedAt: limit.observedAtMs ?? null, explain,
    };
  }

  // 2. The program's own OSC 7501 report.
  if (report) {
    const state = word(report.state);
    const app = clean(report.app, 32);
    explain.push(line(`7501 from ${app ?? "program"}: ${state}, ${age(report.atMs, nowMs)}`));
    if (facts.integration) explain.push(line(`integration ${facts.integration.source} skipped: program reports`));
    if (facts.screen) explain.push(line(`screen rule ${facts.screen.agent}/${facts.screen.ruleId} skipped: program reports`));
    const status = projectDone(kindOf(state), facts, explain);
    const kind = status === "needs-you" ? blockKind(report.kind) : undefined;
    return {
      ...base,
      agent: identifyAgent(report.app) ?? identifyAgent(facts.agentLabel) ?? foregroundAgent,
      status, ...(kind ? { kind } : {}),
      activity: clean(report.msg, MAX_ACTIVITY) ?? clean(report.title, MAX_ACTIVITY),
      source: "osc7501", reportedAt: report.atMs ?? null, explain,
    };
  }

  // 3. An integration report, while its agent is still the one in front.
  const integration = facts.integration;
  const integrationAgent = integration ? identifyAgent(integration.agent) : null;
  const integrationLive = integration != null && (foreground == null || foregroundAgent === integrationAgent);
  if (integration && !integrationLive) {
    explain.push(line(`integration ${integration.source} skipped: ${foreground?.name ?? "another program"} is in front`));
  }
  const screen = facts.screen;
  const screenBlocks = screen != null && screen.state === "blocked" && screen.visibleBlocker;
  if (integration && integrationLive) {
    const state = word(integration.state);
    const overridden = !integration.fullLifecycle && screenBlocks && state !== "blocked";
    if (!overridden) {
      explain.push(line(`integration ${integration.source}: ${state}, ${age(integration.atMs, nowMs)}`));
      if (screen) explain.push(line(`screen rule ${screen.agent}/${screen.ruleId} skipped: integration reports`));
      return {
        ...base, agent: integrationAgent ?? foregroundAgent, status: projectDone(kindOf(state), facts, explain),
        activity: null, source: "integration", reportedAt: integration.atMs ?? null, explain,
      };
    }
    explain.push(line(`integration ${integration.source}: ${state}, overridden by a visible blocker`));
  }

  // 4. The screen-manifest fallback.
  if (screen && screen.state !== "unknown") {
    explain.push(line(`screen rule ${screen.agent}/${screen.ruleId} (${screen.priority}): ${screen.state}`));
    return {
      ...base, agent: identifyAgent(screen.agent) ?? foregroundAgent, status: projectDone(kindOf(screen.state), facts, explain),
      activity: null, source: "screen", reportedAt: null, explain,
    };
  }

  // 5. The foreground process alone; 6. a plain shell.
  if (program) {
    explain.push(line(foregroundAgent ? `${program.name} in front: ${foregroundAgent}, no report yet → idle` : `${program.name} in front, not an agent → idle`));
    return { ...base, agent: foregroundAgent, status: "idle", activity: null, source: "process", reportedAt: null, explain };
  }
  explain.push("shell, no agent → idle");
  return { ...base, agent: null, status: "idle", activity: null, source: "none", reportedAt: null, explain };
}

/** The most urgent status of a group (tab, space, computer, badge). */
export function aggregateAgentStatus(statuses: Iterable<TerminalAgentStatusKind>): TerminalAgentStatusKind {
  let best: TerminalAgentStatusKind = "idle";
  for (const status of statuses) {
    if (TERMINAL_AGENT_STATUS_PRIORITY[status] > TERMINAL_AGENT_STATUS_PRIORITY[best]) best = status;
  }
  return best;
}

/** The terminals `id` started (herdr-core `parent`), in list order. */
export function childrenOf<T extends { id: string; parent?: string | null }>(id: string, terminals: readonly T[]): T[] {
  return terminals.filter((terminal) => terminal.parent === id);
}

const OSC_WORD = /^[a-z][a-z0-9._-]{0,31}$/;

/**
 * One OSC 7501 report, encoded as herdr-core's `Status::encode` writes it
 * (`state`, `kind`, `app`, then base64 `title`/`msg`), for agent integrations
 * that cannot speak 7501 themselves. Words that could break the sequence throw.
 */
export function encodeProgramStatus(report: { state: string; kind?: string; app?: string; title?: string; msg?: string }): string {
  const fields = [`state=${report.state}`];
  for (const [key, value] of [["state", report.state], ["kind", report.kind], ["app", report.app]] as const) {
    if (value !== undefined && !OSC_WORD.test(value)) throw new Error(`invalid 7501 ${key}`);
  }
  if (report.kind) fields.push(`kind=${report.kind}`);
  if (report.app) fields.push(`app=${report.app}`);
  const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text.slice(0, MAX_ACTIVITY))));
  if (report.title) fields.push(`title=${base64(report.title)}`);
  if (report.msg) fields.push(`msg=${base64(report.msg)}`);
  return `\u001b]7501;${fields.join(":")}\u001b\\`;
}

// ---------------------------------------------------------------------------
// Wire facts: what a computer sends about one terminal, so every surface runs
// the resolver itself with its own clock. Bounded; argv never leaves the computer.
// ---------------------------------------------------------------------------

const Text = (max: number) => z.string().max(max);
const Millis = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const WireReportSchema = z.strictObject({
  state: Text(16),
  kind: Text(16).optional(),
  app: Text(32).optional(),
  title: Text(MAX_TEXT).optional(),
  msg: Text(MAX_ACTIVITY).optional(),
  progress: z.number().int().min(0).max(100).optional(),
  atMs: Millis.nullable(),
});
export const TerminalAgentWireFactsSchema = z.strictObject({
  report: WireReportSchema.nullable().optional(),
  records: z.record(Text(64), WireReportSchema)
    .refine((records) => Object.keys(records).length <= TERMINAL_AGENT_MAX_RECORDS).optional(),
  foreground: z.strictObject({
    pid: z.number().int().min(0).max(2 ** 31).nullable().optional(),
    name: Text(64),
    cwd: Text(1_024).nullable().optional(),
    agent: Text(32).nullable().optional(),
  }).nullable().optional(),
  turn: Count.nullable().optional(),
  seenTurn: Count.nullable().optional(),
  /** The parent terminal's `workspaceId:tabId`, when it is a Matrix tab on the same computer. */
  parentKey: Text(80).optional(),
  /** The screen-manifest fallback's verdict, only for agents that never reported 7501 (S4). */
  screen: z.strictObject({
    agent: Text(32),
    state: z.enum(["idle", "working", "blocked", "unknown"]),
    ruleId: Text(64),
    priority: z.number().int().min(-100_000).max(100_000),
    visibleBlocker: z.boolean(),
  }).optional(),
  /**
   * An account-limit screen the agent's last message shows (limit producer, behind the
   * screen-detection switch). An observation only: the screen cannot attest the account,
   * model or conversation. `episodeId` stays the same while the same screen stays.
   */
  limit: z.strictObject({
    agent: z.enum(["claude", "codex"]),
    window: z.enum(["5h", "week", "unknown"]),
    resetsAt: z.iso.datetime().nullable(),
    line: Text(400),
    episodeId: z.uuid(),
    observedAtMs: Millis,
  }).optional(),
  observedAtMs: Millis.nullable(),
});
export type TerminalAgentWireFacts = z.infer<typeof TerminalAgentWireFactsSchema>;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function wireText(value: unknown, max: number): string | undefined {
  return typeof value === "string" ? clean(value, max) ?? undefined : undefined;
}

function wireCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function wireReport(value: unknown, atMs: number | null): z.infer<typeof WireReportSchema> | null {
  const raw = record(value);
  const state = wireText(raw?.state, 16);
  if (!raw || !state) return null;
  const kind = wireText(raw.kind, 16);
  const app = wireText(raw.app, 32);
  const title = wireText(raw.title, MAX_TEXT);
  const msg = wireText(raw.msg, MAX_ACTIVITY);
  const progress = typeof raw.progress === "number" && Number.isInteger(raw.progress) && raw.progress >= 0 && raw.progress <= 100 ? raw.progress : undefined;
  return {
    state: state.toLowerCase(),
    ...(kind ? { kind } : {}), ...(app ? { app } : {}), ...(title ? { title } : {}), ...(msg ? { msg } : {}),
    ...(progress !== undefined ? { progress } : {}),
    atMs,
  };
}

/**
 * Wire facts from one herdr-core terminal record (`terminal.list`/`get`): its
 * 7501 root report and records, the program in front (named, with the agent
 * identified here from argv, which is dropped), its turn and seen turn. A
 * missing core time stays null; it is never replaced with now.
 */
export function agentWireFactsFromHc(raw: unknown, options: { observedAtMs: number | null; parentKey?: string }): TerminalAgentWireFacts {
  const terminal = record(raw) ?? {};
  const statusMs = wireCount(terminal.status_ms);
  const report = wireReport(terminal.status, statusMs);
  const rawRecords = record(terminal.records);
  const records: Record<string, z.infer<typeof WireReportSchema>> = {};
  if (rawRecords) {
    for (const [id, value] of Object.entries(rawRecords).slice(0, TERMINAL_AGENT_MAX_RECORDS)) {
      const key = clean(id, 64);
      const parsed = wireReport(value, null);
      if (key && parsed) records[key] = parsed;
    }
  }
  const rawForeground = record(terminal.foreground);
  const name = wireText(rawForeground?.name, 64);
  const argv = Array.isArray(rawForeground?.argv) ? rawForeground.argv.filter((arg): arg is string => typeof arg === "string").slice(0, 8) : null;
  const foreground = rawForeground && name ? {
    pid: wireCount(rawForeground.pid),
    name,
    cwd: wireText(rawForeground.cwd, 1_024) ?? null,
    agent: agentOfForeground({ name, argv }),
  } : null;
  const seen = Number.parseInt(String(record(terminal.labels)?.["herdr.seen"] ?? ""), 10);
  return {
    report,
    ...(Object.keys(records).length > 0 ? { records } : {}),
    foreground,
    turn: wireCount(terminal.turn),
    seenTurn: Number.isSafeInteger(seen) && seen >= 0 ? seen : null,
    ...(options.parentKey ? { parentKey: options.parentKey.slice(0, 80) } : {}),
    observedAtMs: options.observedAtMs,
  };
}

/**
 * Herdr import, phase 1 (spec 2772 herdr-import.md): the owner's own Herdr sessions, read
 * only. Herdr's grouping comes from its labels; text is bounded and cleaned on the computer.
 */
const HerdrGroupId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const HerdrGroupSchema = z.strictObject({ id: HerdrGroupId, name: Text(120).nullable() });
export const HerdrImportAddressSchema = z.string().regex(/^t[0-9a-z]{1,10}$/);

function herdrLocationNames(where: unknown) {
  const parts = typeof where === "string" && where.length <= 1_024 ? where.split(" / ") : [];
  // The display label has no escaping. Keep the IDs when it can't name the groups unambiguously.
  const [spaceName, tabName] = parts.length <= 2 ? parts : [];
  return { spaceName: clean(spaceName, 120), tabName: clean(tabName, 120) };
}

/** A complete legacy display label can name a tab without proving membership or identity. */
export function herdrTerminalTabDisplayLabel(value: unknown): string | null {
  const { spaceName, tabName } = herdrLocationNames(record(value)?.where);
  return spaceName ? tabName : null;
}

/** Herdr publishes grouping IDs and a display label. OSC titles are independent. */
export function herdrTerminalLocationFromLabels(value: unknown): Pick<HerdrImportTerminal, "space" | "tab"> {
  const labels = record(value);
  const spaceId = HerdrGroupId.safeParse(labels?.["herdr.space"]).data;
  const tabId = HerdrGroupId.safeParse(labels?.["herdr.tab"]).data;
  const { spaceName, tabName } = herdrLocationNames(labels?.where);
  return {
    space: spaceId ? { id: spaceId, name: spaceName } : null,
    tab: tabId ? { id: tabId, name: tabName } : null,
  };
}

export const HerdrImportTerminalSchema = z.strictObject({
  address: HerdrImportAddressSchema,
  /** Same-core address only. The caller scopes it to this computer and Herdr session. */
  parentAddress: HerdrImportAddressSchema.optional(),
  name: Text(120).nullable(),
  title: Text(120).nullable(),
  space: HerdrGroupSchema.nullable(),
  tab: HerdrGroupSchema.nullable(),
  /** Relative to the owner's home directory; null outside it. */
  cwd: Text(1_024).nullable(),
  createdAtMs: Millis.nullable(),
  /** Already adopted by Matrix (`matrix.owner=matrix`). */
  adopted: z.boolean(),
  facts: TerminalAgentWireFactsSchema,
});
export const HerdrImportSessionSchema = z.strictObject({
  session: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
  status: z.enum(["ready", "unavailable"]),
  terminals: z.array(HerdrImportTerminalSchema).max(512),
  truncated: z.literal(true).optional(),
});
export const HerdrImportListSchema = z.array(HerdrImportSessionSchema).max(16);
export type HerdrImportTerminal = z.infer<typeof HerdrImportTerminalSchema>;
export type HerdrImportSession = z.infer<typeof HerdrImportSessionSchema>;

const SidebarParentSchema = z.strictObject({
  key: z.string().regex(/^tws_[a-f0-9]{32}:tt_[a-f0-9]{32}$/),
  incarnation: TerminalFolderSampleSchema.shape.incarnation,
});

/** Private runtime observation, admitted against the current durable tab before projection. */
export const TerminalSidebarBindingSchema = z.strictObject({
  incarnation: TerminalFolderSampleSchema.shape.incarnation,
  paneId: z.string().regex(/^terminal_[0-9]{1,16}$/).optional(),
  parent: SidebarParentSchema.optional(),
  space: HerdrGroupSchema.optional(),
  tab: HerdrGroupSchema.optional(),
});
export type TerminalSidebarBinding = z.infer<typeof TerminalSidebarBindingSchema>;

/** Display text from an active program report, scoped by the caller to a live pane. */
export const TerminalCurrentActionSchema = z.strictObject({
  text: Text(MAX_ACTIVITY).min(1),
  state: z.enum(["working", "blocked"]),
  source: z.literal("program-report"),
});
export type TerminalCurrentAction = z.infer<typeof TerminalCurrentActionSchema>;

export function terminalCurrentAction(
  report: Pick<ProgramStatusReport, "state" | "app" | "msg"> | null | undefined,
  foregroundAgent: string | null | undefined,
): TerminalCurrentAction | undefined {
  const agent = identifyAgent(report?.app);
  const state = report?.state;
  if (!agent || agent !== foregroundAgent || (state !== "working" && state !== "blocked")) return undefined;
  const text = clean(report?.msg, MAX_ACTIVITY);
  return text ? { text, state, source: "program-report" } : undefined;
}

/** Sidebar projection for an explicitly opted-in owner event stream. */
export const TerminalSidebarFactsSchema = z.strictObject({
  launchRepoKey: StudioSpaceRepoKeySchema.optional(),
  incarnation: TerminalFolderSampleSchema.shape.incarnation,
  paneId: TerminalSidebarBindingSchema.shape.paneId,
  workspaceTab: z.strictObject({
    workspaceId: HerdrGroupId,
    workspaceName: Text(120).optional(),
    tabId: HerdrGroupId,
    tabName: Text(120).optional(),
  }),
  agentSessionTitle: Text(120).optional(),
  currentAction: TerminalCurrentActionSchema.optional(),
  foreground: z.strictObject({ name: Text(64), agent: Text(32).optional() }).optional(),
  parent: SidebarParentSchema.optional(),
});
export type TerminalSidebarFacts = z.infer<typeof TerminalSidebarFactsSchema>;

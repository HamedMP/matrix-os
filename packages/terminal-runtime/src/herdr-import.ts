import { readdir } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { agentWireFactsFromHc, type HerdrImportSession, type HerdrImportTerminal } from "@matrix-os/contracts/terminal-agent-status";
import { connectHerdrCore } from "./herdr-core-service.js";
import { HERDR_LABEL, MATRIX_OWNER_VALUE } from "./herdr-labels.js";

/**
 * Herdr import, phase 1: a read-only list of the owner's own Herdr sessions (spec 2772
 * herdr-import.md). A terminal can't move between herdr-core sessions, so import adopts
 * it in place later; this phase never labels, types into or attaches to anything.
 */
export type { HerdrImportSession, HerdrImportTerminal } from "@matrix-os/contracts/terminal-agent-status";

const SESSION_SOCKET = /^([a-z0-9][a-z0-9_-]{0,31})\.sock$/;
const MATRIX_SESSION = /^matrix(?:-|$)/;
const MAX_SESSIONS = 16;
const MAX_TERMINALS = 512;
const MAX_TEXT = 120;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * `MATRIX_HERDR_IMPORT_SESSIONS` (comma list), when set, limits import to those sessions: a QA
 * or shared machine never offers the developer's own Herdr sessions. Unset: every owner session.
 */
export function herdrImportAllowList(env: NodeJS.ProcessEnv): ReadonlySet<string> | null {
  const raw = env.MATRIX_HERDR_IMPORT_SESSIONS?.trim();
  if (!raw) return null;
  return new Set(raw.split(",").map((name) => name.trim()).filter((name) => /^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)));
}

/** The owner's session names among `herdr-core/*.sock`: no holders, no Matrix sessions. */
export function discoverHerdrSessions(entries: readonly string[], allow: ReadonlySet<string> | null = null): string[] {
  const sessions: string[] = [];
  for (const entry of [...entries].sort()) {
    const name = SESSION_SOCKET.exec(entry)?.[1];
    if (!name || MATRIX_SESSION.test(name) || (allow && !allow.has(name))) continue;
    sessions.push(name);
    if (sessions.length >= MAX_SESSIONS) break;
  }
  return sessions;
}

function text(value: unknown, max = MAX_TEXT): string | null {
  if (typeof value !== "string") return null;
  // Owner-written text: no control characters or bidi overrides leave the computer.
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

function homeRelative(path: unknown, homePath: string): string | null {
  if (typeof path !== "string" || !isAbsolute(path)) return null;
  const inside = relative(homePath, path);
  if (inside === "") return "";
  if (inside.startsWith("..") || isAbsolute(inside)) return null;
  return text(inside, 1_024);
}

/** One Herdr terminal for the import list, or null for another machine's or a malformed one. */
export function herdrImportTerminal(raw: unknown, options: { homePath: string; observedAtMs: number }): HerdrImportTerminal | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const address = typeof record.address === "string" ? record.address : null;
  if (!address || !/^t[0-9a-z]{1,10}$/.test(address)) return null;
  const labels = record.labels && typeof record.labels === "object" ? record.labels as Record<string, unknown> : {};
  const where = text(labels.where, 2 * MAX_TEXT);
  const split = where?.indexOf(" / ") ?? -1;
  const spaceName = where ? text(split >= 0 ? where.slice(0, split) : where) : null;
  const tabName = where && split >= 0 ? text(where.slice(split + 3)) : null;
  const spaceId = typeof labels["herdr.space"] === "string" && ID.test(labels["herdr.space"]) ? labels["herdr.space"] : null;
  const tabId = typeof labels["herdr.tab"] === "string" && ID.test(labels["herdr.tab"]) ? labels["herdr.tab"] : null;
  const facts = agentWireFactsFromHc(raw, { observedAtMs: options.observedAtMs });
  // The facts' cwd is the program's; only a home-relative form may leave the computer.
  const foreground = facts.foreground ? { ...facts.foreground, cwd: homeRelative(facts.foreground.cwd, options.homePath) } : facts.foreground;
  return {
    address,
    name: text(record.name),
    title: text(record.title),
    space: spaceId ? { id: spaceId, name: spaceName } : null,
    tab: tabId ? { id: tabId, name: tabName } : null,
    cwd: homeRelative(record.cwd, options.homePath),
    createdAtMs: typeof record.created_ms === "number" && Number.isSafeInteger(record.created_ms) && record.created_ms >= 0 ? record.created_ms : null,
    adopted: labels[HERDR_LABEL.owner] === MATRIX_OWNER_VALUE,
    facts: { ...facts, ...(foreground !== undefined ? { foreground } : {}) },
  };
}

function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), timeoutMs); }),
  ]).finally(() => clearTimeout(timer));
}

/** Each session separately; one that can't be read is `unavailable`, never an error with its details. */
export async function listHerdrImport(options: {
  sessions: readonly string[];
  homePath: string;
  list: (session: string) => Promise<unknown>;
  now?: () => number;
  timeoutMs?: number;
}): Promise<HerdrImportSession[]> {
  const now = options.now ?? Date.now;
  return Promise.all(options.sessions.slice(0, MAX_SESSIONS).map(async (session): Promise<HerdrImportSession> => {
    let result: unknown;
    try {
      result = await withTimeout(options.list(session), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    } catch (error: unknown) {
      console.warn("[terminal-runtime] herdr import: session unavailable", error instanceof Error ? error.name : "unknown_error");
      return { session, status: "unavailable", terminals: [] };
    }
    const raw = result && typeof result === "object" && Array.isArray((result as { terminals?: unknown }).terminals)
      ? (result as { terminals: unknown[] }).terminals : [];
    const observedAtMs = now();
    const terminals: HerdrImportTerminal[] = [];
    let truncated = false;
    for (const entry of raw) {
      const terminal = herdrImportTerminal(entry, { homePath: options.homePath, observedAtMs });
      if (!terminal) continue;
      if (terminals.length >= MAX_TERMINALS) { truncated = true; break; }
      terminals.push(terminal);
    }
    return { session, status: "ready", terminals, ...(truncated ? { truncated: true as const } : {}) };
  }));
}

/**
 * The live reader: the owner's sessions in `$XDG_RUNTIME_DIR/herdr-core`, each read with
 * one unmanaged connection (it never starts or restarts the owner's core).
 */
export function createHerdrImportReader(options: { runtimeDir: string; homePath: string; timeoutMs?: number; allow?: ReadonlySet<string> | null }) {
  const directory = join(options.runtimeDir, "herdr-core");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return async (): Promise<HerdrImportSession[]> => {
    let entries: string[];
    try {
      entries = await readdir(directory);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return listHerdrImport({
      sessions: discoverHerdrSessions(entries, options.allow ?? null),
      homePath: options.homePath,
      timeoutMs,
      list: async (session) => {
        const connection = await connectHerdrCore({ socketPath: join(directory, `${session}.sock`), mode: { managed: false }, timeoutMs });
        try {
          return await connection.call("terminal.list", { all: false }, timeoutMs);
        } finally {
          connection.close();
        }
      },
    });
  };
}

/** The runtime's import option: only with `MATRIX_HERDR_IMPORT=1`. Paths are shown relative to the OS user's home. */
export function herdrImportFromEnv(env: NodeJS.ProcessEnv, homeDir: string): { list(): Promise<HerdrImportSession[]> } | undefined {
  if (env.MATRIX_HERDR_IMPORT !== "1") return undefined;
  const runtimeDir = env.XDG_RUNTIME_DIR?.trim() || `/run/user/${process.getuid?.() ?? 0}`;
  if (!isAbsolute(runtimeDir)) return undefined;
  return { list: createHerdrImportReader({ runtimeDir, homePath: homeDir, allow: herdrImportAllowList(env) }) };
}

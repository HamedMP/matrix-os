import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink, type FileHandle } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { withBackgroundRuntimeLock } from "../background-runtime-lock.js";
import { codexTerminalToolInput, type OrderedCodexHookEvent } from "./codex-terminal-hook-action.js";

const RECENT_MS = 15_000; // Longer than the installed hook timeout.
const MAX_COMPLETIONS = 128;
const MAX_LEDGER_BYTES = 16_384;
const IDENTIFIER = /^[A-Za-z0-9._:-]{1,128}$/;
const HASH = /^[a-f0-9]{64}$/;
const UUID_V7 = /^([a-f0-9]{8})-([a-f0-9]{4})-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const READ_LEDGER = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

type Completion = [key: string, expiresAt: number];
type Turn = { key: string; startedAtMs?: number; ended?: true };
type Ledger = {
  scope: string;
  updatedAt: number;
  entries: Completion[];
  overflowUntil?: number;
  active?: { tool: string; turn: string };
  pendingApproval?: { turn: string; fingerprint?: string };
  currentTurn?: Turn;
};

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function identity(value: unknown): string | undefined {
  return typeof value === "string" && IDENTIFIER.test(value) ? value : undefined;
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function privateDirectory(path: string, uid: number): Promise<boolean> {
  const stat = await lstat(path);
  return stat.isDirectory() && stat.uid === uid && (stat.mode & 0o077) === 0;
}

async function readLedger(path: string): Promise<Ledger | undefined> {
  const file = await open(path, READ_LEDGER).catch((error: unknown) => { if (!hasCode(error, "ENOENT")) throw error; });
  if (!file) return;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_LEDGER_BYTES) throw new Error("Invalid Codex status ledger");
    const bytes = Buffer.alloc(MAX_LEDGER_BYTES + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > MAX_LEDGER_BYTES) throw new Error("Invalid Codex status ledger");
    const raw = JSON.parse(bytes.toString("utf8", 0, bytesRead)) as Ledger;
    const pending = raw.pendingApproval;
    const current = raw.currentTurn;
    if (!HASH.test(raw.scope) || !Number.isSafeInteger(raw.updatedAt) || !Array.isArray(raw.entries) || raw.entries.length > MAX_COMPLETIONS ||
      raw.entries.some(entry => !Array.isArray(entry) || !HASH.test(entry[0]) || !Number.isSafeInteger(entry[1])) ||
      (raw.overflowUntil !== undefined && !Number.isSafeInteger(raw.overflowUntil)) ||
      (raw.active && (!HASH.test(raw.active.tool) || !HASH.test(raw.active.turn))) ||
      (pending !== undefined && (!pending || !HASH.test(pending.turn) ||
        (pending.fingerprint !== undefined && !HASH.test(pending.fingerprint)))) ||
      (current !== undefined && (!current || !HASH.test(current.key) ||
        (current.startedAtMs !== undefined && !Number.isSafeInteger(current.startedAtMs)) ||
        (current.ended !== undefined && current.ended !== true)))) throw new Error("Invalid Codex status ledger");
    return raw;
  } finally { await file.close(); }
}

async function saveLedger(path: string, value: Ledger): Promise<void> {
  // A fixed staging name per slot keeps even process-death leftovers bounded.
  const temp = `${path}.next`;
  await unlink(temp).catch((error: unknown) => { if (!hasCode(error, "ENOENT")) throw error; });
  const file = await open(temp, "wx", 0o600);
  try { await file.writeFile(JSON.stringify(value)); }
  finally { await file.close(); }
  await rename(temp, path);
}

function rememberCompletion(ledger: Ledger, key: string, now: number): void {
  ledger.entries = ledger.entries.filter(([known]) => known !== key);
  if (ledger.entries.length >= MAX_COMPLETIONS) ledger.overflowUntil = now + RECENT_MS;
  else ledger.entries.push([key, now + RECENT_MS]);
}

/** Codex 0.171.0 uses UUIDv7 submission IDs for native turns. Only their timestamps are ordered. */
function observeTurn(ledger: Ledger, event: OrderedCodexHookEvent, turn: Turn, now: number): boolean {
  const current = ledger.currentTurn;
  if (current?.key === turn.key) return !current.ended;
  if (ledger.entries.some(([key]) => key === turn.key)) return false;
  const previous = current?.key ?? ledger.pendingApproval?.turn ?? ledger.active?.turn;
  if (previous && previous !== turn.key) {
    // A foreign Stop or Interrupt never proves a new turn is active.
    if (event === "Stop" || event === "Interrupt") return false;
    const previousStart = current ? current.startedAtMs : ledger.updatedAt;
    const elapsed = previousStart !== undefined && turn.startedAtMs !== undefined ? turn.startedAtMs - previousStart : 0;
    if (elapsed < 0) return false;
    const afterOpaqueEnd = current?.ended && current.startedAtMs === undefined && turn.startedAtMs === undefined;
    if (event !== "UserPromptSubmit" && elapsed === 0 && !afterOpaqueEnd) return false;
    rememberCompletion(ledger, previous, now);
    delete ledger.active;
    delete ledger.pendingApproval;
  }
  ledger.currentTurn = turn;
  return true;
}

/** Async Codex starts may finish after their synchronous completion hook. Retire the exact tool first. */
export async function writeOrderedCodexAction(event: OrderedCodexHookEvent, payload: Record<string, unknown>, tty: FileHandle, sequence: string): Promise<void> {
  const sessionId = identity(payload.session_id);
  const turnId = identity(payload.turn_id);
  const useId = identity(payload.tool_use_id);
  const runtime = process.env.XDG_RUNTIME_DIR;
  const uid = process.getuid?.();
  if (process.platform !== "linux" || !runtime || !isAbsolute(runtime) || uid === undefined) {
    if (event !== "PreToolUse" && event !== "Interrupt") await tty.write(sequence);
    return;
  }
  if (payload.hook_event_name !== event || !sessionId || !turnId ||
    ((event === "PreToolUse" || event === "PostToolUse") && !useId)) {
    return;
  }
  if (!await privateDirectory(runtime, uid)) return;
  const directory = join(runtime, "matrix-codex-actions");
  await mkdir(directory, { mode: 0o700 }).catch((error: unknown) => { if (!hasCode(error, "EEXIST")) throw error; });
  if (!await privateDirectory(directory, uid)) return;
  const stat = await tty.stat({ bigint: true });
  const scope = digest([sessionId, String(stat.dev), String(stat.ino)]);
  const turn = digest(["turn", turnId]);
  const uuid = UUID_V7.exec(turnId);
  const observedTurn: Turn = { key: turn, ...(uuid ? { startedAtMs: Number.parseInt(`${uuid[1]}${uuid[2]}`, 16) } : {}) };
  const tool = digest(["tool", turnId, useId]);
  const endsTurn = event === "Stop" || event === "Interrupt";
  // PermissionRequest carries the native tool input and turn, but has no tool_use_id.
  const input = codexTerminalToolInput(payload);
  const approval = input ? digest(["approval", scope, turnId, input.name, input.command]) : undefined;
  // Three fixed files per one of 4096 slots. A busy collision suppresses the advisory start.
  const path = join(directory, scope.slice(0, 3));
  await withBackgroundRuntimeLock(`${path}.lock`, async () => {
    const now = Date.now();
    const previous = await readLedger(path);
    if (previous && previous.scope !== scope && now - previous.updatedAt < RECENT_MS) {
      if (event !== "PreToolUse" && event !== "Interrupt") await tty.write(sequence);
      return;
    }
    const ledger: Ledger = previous?.scope === scope ? previous : { scope, updatedAt: now, entries: [] };
    ledger.entries = ledger.entries.filter(([, expiresAt]) => expiresAt > now);
    const observed = observeTurn(ledger, event, observedTurn, now);
    ledger.updatedAt = now;
    if (!observed) {
      if (ledger.currentTurn?.key !== turn && (endsTurn || event === "PostToolUse")) {
        rememberCompletion(ledger, endsTurn ? turn : tool, now);
        await saveLedger(path, ledger);
      }
      return;
    }
    let publish = true;
    if (event === "PreToolUse") {
      if (ledger.pendingApproval || (ledger.overflowUntil ?? 0) > now ||
        ledger.entries.some(([key]) => key === tool || key === approval)) return;
      ledger.active = { tool, turn };
    } else if (event === "PermissionRequest") {
      ledger.pendingApproval = { turn, ...(approval ? { fingerprint: approval } : {}) };
    } else if (event === "UserPromptSubmit") {
      if (ledger.pendingApproval || ledger.active) return;
    } else {
      if (event === "PostToolUse") ledger.entries = ledger.entries.filter(([known]) => known !== approval);
      rememberCompletion(ledger, endsTurn ? turn : tool, now);
      if (endsTurn) ledger.currentTurn = { ...observedTurn, ended: true };

      const active = ledger.active;
      const pending = ledger.pendingApproval;
      const endsActive = active && (endsTurn ? active.turn === turn : active.tool === tool);
      const endsApproval = pending?.turn === turn && (endsTurn || (approval !== undefined && pending.fingerprint === approval));
      publish = pending ? endsApproval : !active || !!endsActive;
      if (endsApproval) delete ledger.pendingApproval;
      if (endsActive || endsApproval) delete ledger.active;
    }
    await saveLedger(path, ledger);
    if (publish) await tty.write(sequence);
  });
}

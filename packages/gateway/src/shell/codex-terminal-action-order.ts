import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink, type FileHandle } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { withBackgroundRuntimeLock } from "../background-runtime-lock.js";
import { codexTerminalToolInput } from "./codex-terminal-hook-action.js";

const RECENT_MS = 15_000; // Longer than the installed hook timeout.
const MAX_COMPLETIONS = 128;
const MAX_LEDGER_BYTES = 16_384;
const IDENTIFIER = /^[A-Za-z0-9._:-]{1,128}$/;
const HASH = /^[a-f0-9]{64}$/;
const READ_LEDGER = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

type HookEvent = "PreToolUse" | "PostToolUse" | "PermissionRequest" | "Stop";
type Completion = [key: string, expiresAt: number];
type Ledger = {
  scope: string;
  updatedAt: number;
  entries: Completion[];
  overflowUntil?: number;
  active?: { tool: string; turn: string };
  pendingApproval?: { turn: string; fingerprint?: string };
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
    if (!HASH.test(raw.scope) || !Number.isSafeInteger(raw.updatedAt) || !Array.isArray(raw.entries) || raw.entries.length > MAX_COMPLETIONS ||
      raw.entries.some(entry => !Array.isArray(entry) || !HASH.test(entry[0]) || !Number.isSafeInteger(entry[1])) ||
      (raw.overflowUntil !== undefined && !Number.isSafeInteger(raw.overflowUntil)) ||
      (raw.active && (!HASH.test(raw.active.tool) || !HASH.test(raw.active.turn))) ||
      (pending !== undefined && (!pending || !HASH.test(pending.turn) ||
        (pending.fingerprint !== undefined && !HASH.test(pending.fingerprint))))) throw new Error("Invalid Codex status ledger");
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

/** Async Codex starts may finish after their synchronous completion hook. Retire the exact tool first. */
export async function writeOrderedCodexAction(event: HookEvent, payload: Record<string, unknown>, tty: FileHandle, sequence: string): Promise<void> {
  const sessionId = identity(payload.session_id);
  const turnId = identity(payload.turn_id);
  const useId = identity(payload.tool_use_id);
  const runtime = process.env.XDG_RUNTIME_DIR;
  const uid = process.getuid?.();
  if (process.platform !== "linux" || payload.hook_event_name !== event || !sessionId || !turnId ||
    ((event === "PreToolUse" || event === "PostToolUse") && !useId) || !runtime || !isAbsolute(runtime) || uid === undefined) {
    if (event !== "PreToolUse") await tty.write(sequence);
    return;
  }
  if (!await privateDirectory(runtime, uid)) return;
  const directory = join(runtime, "matrix-codex-actions");
  await mkdir(directory, { mode: 0o700 }).catch((error: unknown) => { if (!hasCode(error, "EEXIST")) throw error; });
  if (!await privateDirectory(directory, uid)) return;
  const stat = await tty.stat({ bigint: true });
  const scope = digest([sessionId, String(stat.dev), String(stat.ino)]);
  const turn = digest(["turn", turnId]);
  const tool = digest(["tool", turnId, useId]);
  // PermissionRequest carries the native tool input and turn, but has no tool_use_id.
  const input = codexTerminalToolInput(payload);
  const approval = input ? digest(["approval", scope, turnId, input.name, input.command]) : undefined;
  // Three fixed files per one of 4096 slots. A busy collision suppresses the advisory start.
  const path = join(directory, scope.slice(0, 3));
  await withBackgroundRuntimeLock(`${path}.lock`, async () => {
    const now = Date.now();
    const previous = await readLedger(path);
    if (previous && previous.scope !== scope && now - previous.updatedAt < RECENT_MS) {
      if (event !== "PreToolUse") await tty.write(sequence);
      return;
    }
    const ledger: Ledger = previous?.scope === scope ? previous : { scope, updatedAt: now, entries: [] };
    ledger.updatedAt = now;
    ledger.entries = ledger.entries.filter(([, expiresAt]) => expiresAt > now);
    let publish = true;
    if (event === "PreToolUse") {
      if (ledger.pendingApproval || (ledger.overflowUntil ?? 0) > now ||
        ledger.entries.some(([key]) => key === tool || key === turn || key === approval)) return;
      ledger.active = { tool, turn };
    } else if (event === "PermissionRequest") {
      ledger.pendingApproval = { turn, ...(approval ? { fingerprint: approval } : {}) };
    } else {
      const key = event === "Stop" ? turn : tool;
      ledger.entries = ledger.entries.filter(([known]) => known !== key && (event !== "PostToolUse" || known !== approval));
      if (ledger.entries.length >= MAX_COMPLETIONS) ledger.overflowUntil = now + RECENT_MS;
      else ledger.entries.push([key, now + RECENT_MS]);

      const active = ledger.active;
      const pending = ledger.pendingApproval;
      const endsActive = active && (event === "Stop" ? active.turn === turn : active.tool === tool);
      const endsApproval = pending?.turn === turn && (event === "Stop" || (approval !== undefined && pending.fingerprint === approval));
      publish = pending ? endsApproval : !active || !!endsActive;
      if (endsApproval) delete ledger.pendingApproval;
      if (endsActive || endsApproval) delete ledger.active;
    }
    await saveLedger(path, ledger);
    if (publish) await tty.write(sequence);
  });
}

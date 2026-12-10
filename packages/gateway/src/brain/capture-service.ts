import type { BrainAnalytics } from "./analytics.js";
import { sql, type Kysely } from "kysely";
import {
  BRAIN_CAPTURE_RATE_PER_MINUTE, BrainCaptureChannelSchema, BRAIN_NOTE_MAX_BYTES, BRAIN_UNDO_WINDOW_MS, BrainCaptureInputSchema,
  type BrainCapture, type BrainCaptureInput, type BrainDetection,
} from "@matrix-os/contracts/brain";
import type { BrainDatabase } from "./database.js";
import { detectCapture } from "./detect.js";
import { BrainError } from "./errors.js";
import { assertBrainMoveWritable } from "./file-moves.js";
import type { BrainEventBus } from "./events.js";
import { BrainRateLimiter } from "./rate-limit.js";
import { BRAIN_TEMPLATES, BrainNoteConflict, type VaultService } from "./vault-service.js";
import { addCaptureTask } from "./todo-target.js";

const APPEND_ATTEMPTS = 3;
/** Server-side grace on top of the 5 s undo window the UI shows, for network latency. */
const UNDO_GRACE_MS = 3_000;
const CAPTURED_HEADING = "## Captured today";

/** The one way anything writes into Brain (overlay, Chat, Telegram/WhatsApp via WS-13, share sheet via WS-17). */
export interface BrainCapturePort {
  capture(ownerId: string, input: BrainCaptureInput): Promise<BrainCapture>;
}

export function dailyPath(date: string): string {
  return `Daily/${date}.md`;
}

export function dailyTemplate(date: string, template = BRAIN_TEMPLATES["Templates/Daily.md"]!): string {
  return template.replaceAll("{{date}}", date);
}

const marker = (id: string) => `<!-- capture:${id} -->`;
/** Prefix of a capture sent to Todo, in the daily note's log line. */
const TODO_BOX = "☐";

/** The exact lines Brain writes for one capture: a "- HH:MM " bullet, indented continuations, the marker last. */
function captureBlock(id: string, time: string, text: string): string[] {
  const [first = "", ...rest] = text.trim().split(/\r?\n/);
  const bullet = [`- ${time} ${first}`, ...rest.map((line) => `  ${line}`)];
  bullet[bullet.length - 1] += ` ${marker(id)}`;
  return bullet;
}

/** Appends a capture bullet under "Captured today" (added at the end when missing). Idempotent by marker. */
export function appendCapture(content: string, id: string, time: string, text: string): string {
  if (content.includes(marker(id))) return content;
  const bullet = captureBlock(id, time, text);
  const lines = content.replace(/\s+$/, "").split("\n");
  const heading = lines.findIndex((line) => line.trim() === CAPTURED_HEADING);
  if (heading === -1) return `${lines.join("\n")}\n\n${CAPTURED_HEADING}\n${bullet.join("\n")}\n`;
  let end = heading + 1;
  while (end < lines.length && !/^#{1,2}\s/.test(lines[end]!)) end++;
  while (end > heading + 1 && lines[end - 1]!.trim() === "") end--;
  lines.splice(end, 0, ...bullet);
  return `${lines.join("\n")}\n`;
}

/**
 * Removes the capture bullet that carries this id's marker; text the person wrote stays. The block
 * must still look exactly as Brain wrote it (a "- HH:MM " bullet followed only by indented
 * continuation lines up to the marker); otherwise nothing is removed and undo is refused.
 *
 * With `capturedText` (the text saved on the capture row) the block must also equal, line for line,
 * what Brain appended for that text: a bullet whose words the person changed is theirs, not Brain's.
 */
export function removeCapture(content: string, id: string, capturedText?: string): { content: string; removed: boolean } {
  const lines = content.split("\n");
  const at = lines.findIndex((line) => line.includes(marker(id)));
  if (at === -1) return { content, removed: false };
  // Production Undo knows the saved text. Only marker-only callers need a fixed scan bound.
  const maxContinuations = capturedText === undefined ? 200 : capturedText.split("\n").length - 1;
  let start = at;
  while (start > 0 && start > at - maxContinuations && lines[start]!.startsWith("  ")) start--;
  const time = /^- (\d\d:\d\d) /.exec(lines[start]!)?.[1];
  if (!time) return { content, removed: false };
  if (capturedText !== undefined) {
    const actual = lines.slice(start, at + 1);
    const matches = (text: string) => {
      const expected = captureBlock(id, time, text);
      return actual.length === expected.length && actual.every((line, i) => line === expected[i]);
    };
    // A Todo capture is appended with its checkbox ("☐ text").
    if (!matches(capturedText) && !matches(`${TODO_BOX} ${capturedText}`)) return { content, removed: false };
  }
  lines.splice(start, at - start + 1);
  return { content: lines.join("\n"), removed: true };
}

export interface CaptureServiceOptions {
  db: Kysely<BrainDatabase>;
  vault: VaultService;
  now?: () => Date;
  ratePerMinute?: number;
  analytics?: BrainAnalytics;
  events?: Pick<BrainEventBus, "appendCommitted">;
}

/** Captures in flight at once (each queue entry lives only while its capture is being written). */
const MAX_CAPTURE_QUEUES = 1_000;

export class BrainCaptureService implements BrainCapturePort {
  private readonly limiter: BrainRateLimiter;
  private readonly now: () => Date;
  /** Per-capture queue: an append (or its replay) and an undo of the same capture never interleave. */
  private readonly captureQueues = new Map<string, Promise<void>>();

  constructor(private readonly options: CaptureServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.limiter = new BrainRateLimiter(options.ratePerMinute ?? BRAIN_CAPTURE_RATE_PER_MINUTE, 10_000, () => this.now().getTime());
  }

  async capture(ownerId: string, raw: BrainCaptureInput): Promise<BrainCapture> {
    const input = BrainCaptureInputSchema.parse(raw);
    const now = this.now();
    const localDate = input.localDate ?? now.toISOString().slice(0, 10);
    const localTime = input.localTime ?? now.toISOString().slice(11, 16);
    // A Todo capture is logged in today's note too, so the capture still has one place in the vault.
    const targetPath = input.target.kind === "note" ? input.target.path : dailyPath(localDate);
    const todo = input.target.kind === "todo";
    const existing = () => this.options.db.selectFrom("brain_captures").selectAll()
      .where("owner_id", "=", ownerId).where("client_capture_id", "=", input.clientCaptureId).executeTakeFirst();
    // A replay answers from its row and uses no quota. Quota is admitted before a new row exists,
    // so a refused capture is never a `pending` row that a concurrent replay could append.
    const known = await existing();
    let created = known;
    if (!known) {
      if (!this.limiter.take(ownerId)) throw new BrainError("capacity");
      created = await this.options.vault.withOwnerMutation(() => this.options.db.transaction().execute(async (trx) => {
        await assertBrainMoveWritable(trx, ownerId, targetPath);
        return trx.insertInto("brain_captures")
          .values({ owner_id: ownerId, client_capture_id: input.clientCaptureId, channel: input.channel, text: input.text, target_path: targetPath, local_date: localDate })
          .onConflict((oc) => oc.columns(["owner_id", "client_capture_id"]).doNothing())
          .returningAll().executeTakeFirst();
      })) ?? await existing();
    }
    if (!created) throw new BrainError("conflict");
    const row = created;
    // A replay of a capture that never finished appending finishes it; the markers keep it single.
    if (row.status === "pending" && todo) {
      try {
        const due = detectCapture(row.text, localDateOf(row.local_date), []).dates[0]?.date ?? null;
        await addCaptureTask(this.options.db, { captureId: row.id, text: row.text, due, dailyPath: row.target_path });
      } catch (error: unknown) {
        // No Todo table yet: refuse the whole capture rather than log a task that does not exist.
        if (!known) await this.options.db.deleteFrom("brain_captures").where("id", "=", row.id).where("status", "=", "pending").execute();
        throw error;
      }
    }
    if (row.status === "pending") {
      await this.serialized(row.id, async () => {
        // Re-read under the queue: an undo that ran first must not be followed by a re-append.
        const fresh = await this.options.db.selectFrom("brain_captures").select("status").where("id", "=", row.id).executeTakeFirst();
        if (fresh?.status !== "pending") return;
        await this.mutateNote(row.id, (content) => appendCapture(content, row.id, localTime, todo ? `${TODO_BOX} ${row.text}` : row.text), localDateOf(row.local_date));
        const saved = await this.options.db.updateTable("brain_captures").set({ status: "saved" })
          .where("id", "=", row.id).where("status", "=", "pending").returning("id").executeTakeFirst();
        if (saved) await this.options.events?.appendCommitted(ownerId, {
          type: "brain.capture.saved", payload: { captureId: saved.id, channel: BrainCaptureChannelSchema.parse(row.channel) },
        });
      });
    }
    const current = await this.options.db.selectFrom("brain_captures").selectAll().where("id", "=", row.id).executeTakeFirstOrThrow();
    if (!known) this.options.analytics?.("brain_capture_saved", { channel: input.channel, target: input.target.kind });
    return toCapture(current, known !== undefined);
  }

  async trackMove(ownerId: string, from: string, to: string, db = this.options.db): Promise<void> {
    await db.updateTable("brain_captures").set({ target_path: to })
      .where("owner_id", "=", ownerId).where("target_path", "=", from).execute();
  }

  async undo(ownerId: string, id: string): Promise<BrainCapture> {
    const known = await this.options.db.selectFrom("brain_captures").select("id")
      .where("owner_id", "=", ownerId).where("id", "=", id).executeTakeFirst();
    if (!known) throw new BrainError("not_found");
    return this.serialized(id, () => this.undoNow(ownerId, id));
  }

  private async undoNow(ownerId: string, id: string): Promise<BrainCapture> {
    const row = await this.options.db.selectFrom("brain_captures").selectAll()
      .where("owner_id", "=", ownerId).where("id", "=", id).executeTakeFirst();
    if (!row) throw new BrainError("not_found");
    if (row.status === "undone") return toCapture(row, true);
    if (this.now().getTime() - new Date(row.created_at).getTime() > BRAIN_UNDO_WINDOW_MS + UNDO_GRACE_MS) throw new BrainError("conflict");
    await this.mutateNote(row.id, (content) => {
      // Only a verified block on the version replaced by the etag-checked write can be undone.
      const result = removeCapture(content, row.id, row.text);
      if (!result.removed) throw new BrainError("conflict");
      return result.content;
    }, null);
    const updated = await this.options.db.updateTable("brain_captures").set({ status: "undone" })
      .where("id", "=", id).where("owner_id", "=", ownerId).returningAll().executeTakeFirstOrThrow();
    return toCapture(updated, false);
  }

  private serialized<T>(id: string, run: () => Promise<T>): Promise<T> {
    const previous = this.captureQueues.get(id);
    if (!previous && this.captureQueues.size >= MAX_CAPTURE_QUEUES) return Promise.reject(new BrainError("capacity"));
    const result = (previous ?? Promise.resolve()).then(run);
    // The caller sees the result and any error; the queue only needs to know it settled.
    const settled = result.then(() => undefined, () => undefined);
    this.captureQueues.set(id, settled);
    void settled.then(() => { if (this.captureQueues.get(id) === settled) this.captureQueues.delete(id); });
    return result;
  }

  detect(text: string, localDate: string | undefined, knownPeople: readonly string[]): BrainDetection {
    return detectCapture(text, localDate ?? this.now().toISOString().slice(0, 10), knownPeople);
  }

  /**
   * Read-modify-write with the note's etag, retried on a concurrent edit; text is never lost. A
   * missing daily note is seeded from Templates/Daily.md; any other missing note starts empty.
   */
  private async mutateNote(captureId: string, change: (content: string) => string, captureDate: string | null): Promise<void> {
    const target = () => this.options.db.selectFrom("brain_captures").select(["target_path", "owner_id"])
      .where("id", "=", captureId).executeTakeFirstOrThrow();
    for (let attempt = 0; attempt < APPEND_ATTEMPTS; attempt++) {
      const { target_path: path, owner_id: ownerId } = await target();
      const stillAtPath = async () => {
        if ((await target()).target_path !== path) return false;
        await assertBrainMoveWritable(this.options.db, ownerId, path);
        return true;
      };
      const base = await this.readOrSeed(path, captureDate && path === dailyPath(captureDate) ? captureDate : null);
      const next = change(base.content);
      if (next === base.content) {
        if (await stillAtPath()) return;
        continue;
      }
      if (Buffer.byteLength(next) > BRAIN_NOTE_MAX_BYTES) throw new BrainError("too_large");
      try {
        await this.options.vault.write({ path, content: next, baseEtag: base.etag }, stillAtPath);
        return;
      } catch (error: unknown) {
        if (!(error instanceof BrainNoteConflict)) throw error;
      }
    }
    throw new BrainError("conflict");
  }

  private async readOrSeed(path: string, dailyDate: string | null): Promise<{ content: string; etag: string | null }> {
    try {
      const note = await this.options.vault.read(path);
      return { content: note.content, etag: note.etag };
    } catch (error: unknown) {
      if (!(error instanceof BrainError) || error.code !== "not_found") throw error;
      return { content: dailyDate === null ? "" : await this.dailySeed(dailyDate), etag: null };
    }
  }

  private async dailySeed(date: string): Promise<string> {
    try {
      return dailyTemplate(date, (await this.options.vault.read("Templates/Daily.md")).content);
    } catch (error: unknown) {
      if (error instanceof BrainError && error.code === "not_found") return dailyTemplate(date);
      throw error;
    }
  }

  async capturedOn(ownerId: string, date: string) {
    return this.options.db.selectFrom("brain_captures").select(["id", "text", "created_at", "channel"])
      .where("owner_id", "=", ownerId).where("local_date", "=", date).where("status", "=", "saved")
      .orderBy("created_at").limit(200).execute();
  }

  /** Count of rows, for tests and status. */
  async count(ownerId: string): Promise<number> {
    const row = await this.options.db.selectFrom("brain_captures").select(sql<string>`count(*)`.as("n"))
      .where("owner_id", "=", ownerId).executeTakeFirstOrThrow();
    return Number(row.n);
  }
}

function localDateOf(value: unknown): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function toCapture(row: { id: string; client_capture_id: string; status: string; target_path: string; text: string; created_at: Date | string }, replayed: boolean): BrainCapture {
  const created = new Date(row.created_at);
  return {
    id: row.id, clientCaptureId: row.client_capture_id, status: row.status === "undone" ? "undone" : "saved",
    targetPath: row.target_path, text: row.text, createdAt: created.toISOString(),
    undoUntil: new Date(created.getTime() + BRAIN_UNDO_WINDOW_MS).toISOString(), replayed,
  };
}

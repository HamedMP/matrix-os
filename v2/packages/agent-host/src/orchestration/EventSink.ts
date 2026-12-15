import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ChatSession, Item, StreamItem, Turn, type ChatEvent, type SessionId, type TurnId } from "../chat.ts";

type Change = { kind: "event"; event: ChatEvent } | Omit<Extract<StreamItem, { chunk: string }>, "seq">;
type Listener = (item: StreamItem) => void;

function decode<T>(schema: z.ZodType<T>, row: unknown) {
  return schema.parse(JSON.parse(z.object({ body: z.string() }).parse(row).body));
}

export class EventSink {
  private db: DatabaseSync;
  private listeners = new Map<SessionId, Set<Listener>>();

  constructor(home: string) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(home, "chat.db"));
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, body TEXT NOT NULL, native TEXT, seq INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS turns(id TEXT PRIMARY KEY, session TEXT NOT NULL, body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS turns_by_session ON turns(session);
      CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY, turn TEXT NOT NULL, body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS items_by_turn ON items(turn);
      CREATE TABLE IF NOT EXISTS events(session TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(session,seq));
      CREATE TABLE IF NOT EXISTS worktrees(path TEXT PRIMARY KEY,identity TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, digest TEXT NOT NULL, body TEXT NOT NULL);
    `);
  }
  managed(path: string, identity: string) {
    return !!this.db.prepare("SELECT 1 FROM worktrees WHERE path=? AND identity=?").get(path, identity);
  }
  track(path: string, identity: string | null) {
    if (identity === null) this.db.prepare("DELETE FROM worktrees WHERE path=?").run(path);
    else this.db.prepare("INSERT OR REPLACE INTO worktrees VALUES(?,?)").run(path, identity);
  }
  close() {
    this.listeners.clear();
    this.db.close();
  }
  session(id: SessionId) {
    return decode(ChatSession, this.db.prepare("SELECT body FROM sessions WHERE id=?").get(id));
  }
  hasNotice(id: SessionId, server: string) {
    return (
      this.db
        .prepare(
          "SELECT 1 FROM items JOIN turns ON items.turn=turns.id WHERE turns.session=? AND json_extract(items.body,'$.type')='notice' AND json_extract(items.body,'$.server')=? LIMIT 1",
        )
        .get(id, server) !== undefined
    );
  }
  hasSession(id: SessionId) {
    return this.db.prepare("SELECT 1 FROM sessions WHERE id=?").get(id) !== undefined;
  }
  queuedSessions() {
    return this.db
      .prepare(
        "SELECT body FROM sessions WHERE json_array_length(body,'$.queue.items')>0 AND json_extract(body,'$.queue.paused') IS NULL",
      )
      .all()
      .map((row) => decode(ChatSession, row).id);
  }
  sessions(computerId: string, limit = 500) {
    return this.db
      .prepare(
        "SELECT json_remove(body,'$.queue') AS body FROM sessions WHERE json_extract(body,'$.computerId')=? ORDER BY json_extract(body,'$.updatedAt') DESC LIMIT ?",
      )
      .all(computerId, limit)
      .map((row) => decode(ChatSession, row));
  }
  native(id: SessionId) {
    return z
      .object({ native: z.string().nullable() })
      .parse(this.db.prepare("SELECT native FROM sessions WHERE id=?").get(id)).native;
  }
  turn(session: SessionId, turn: TurnId) {
    return decode(Turn, this.db.prepare("SELECT body FROM turns WHERE session=? AND id=?").get(session, turn));
  }
  latest(id: SessionId) {
    return decode(Turn, this.db.prepare("SELECT body FROM turns WHERE session=? ORDER BY rowid DESC LIMIT 1").get(id));
  }
  items(turn: TurnId) {
    return this.db
      .prepare("SELECT body FROM items WHERE turn=? ORDER BY rowid")
      .all(turn)
      .map((row) => decode(Item, row));
  }
  unfinished() {
    return this.db
      .prepare("SELECT body FROM turns WHERE json_extract(body,'$.endedAt') IS NULL")
      .all()
      .map((row) => decode(Turn, row));
  }
  receipt(id: string, digest: string) {
    const row = this.db.prepare("SELECT digest,body FROM receipts WHERE id=?").get(id);
    if (!row) return;
    const saved = z.object({ digest: z.string(), body: z.string() }).parse(row);
    if (digest !== saved.digest) throw new Error("Request ID conflict");
    return saved.body;
  }
  private project(event: ChatEvent) {
    switch (event.type) {
      case "session.updated":
        this.db
          .prepare("INSERT INTO sessions(id,body) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
          .run(event.session.id, JSON.stringify(event.session));
        break;
      case "turn.updated":
        this.db
          .prepare("INSERT INTO turns VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
          .run(event.turn.id, event.turn.sessionId, JSON.stringify(event.turn));
        break;
      case "item.updated":
        this.db
          .prepare("INSERT INTO items VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
          .run(event.item.id, event.item.turnId, JSON.stringify(event.item));
        break;
    }
  }

  commit(
    sessionId: SessionId,
    changes: Change[],
    options: { native?: string; receipt?: { id: string; digest: string; body: string } | undefined } = {},
  ) {
    this.db.exec("BEGIN IMMEDIATE");
    let frames: StreamItem[];
    try {
      frames = changes.map((change) => {
        if (change.kind === "event") this.project(change.event);
        else {
          const updated = this.db
            .prepare(`UPDATE items SET body=json_set(body,'$.text',json_extract(body,'$.text') || ?) WHERE id=?`)
            .run(change.chunk, change.itemId);
          if (updated.changes !== 1) throw new Error("Unknown text item");
        }
        const seq = z
          .object({ seq: z.number() })
          .parse(this.db.prepare("UPDATE sessions SET seq=seq+1 WHERE id=? RETURNING seq").get(sessionId)).seq;
        const frame = StreamItem.parse({ ...change, seq });
        this.db.prepare("INSERT INTO events VALUES(?,?,?)").run(sessionId, seq, JSON.stringify(frame));
        this.db.prepare("DELETE FROM events WHERE session=? AND seq<=?").run(sessionId, seq - 2048);
        return frame;
      });
      if (options.native) this.db.prepare("UPDATE sessions SET native=? WHERE id=?").run(options.native, sessionId);
      const receipt = options.receipt;
      if (receipt) this.db.prepare("INSERT INTO receipts VALUES(?,?,?)").run(receipt.id, receipt.digest, receipt.body);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    for (const frame of frames) {
      for (const listener of this.listeners.get(sessionId) ?? []) listener(frame);
    }
  }

  subscribe(sessionId: SessionId, afterSeq: number | null | undefined, send: Listener) {
    const session = this.session(sessionId);
    const { seq, first } = z
      .object({ seq: z.number(), first: z.number() })
      .parse(this.db.prepare("SELECT max(seq) seq,min(seq) first FROM events WHERE session=?").get(sessionId));
    if (afterSeq == null || afterSeq < first - 1 || afterSeq > seq) {
      const turns = this.db
        .prepare("SELECT body FROM turns WHERE session=? ORDER BY rowid DESC LIMIT 101")
        .all(sessionId);
      const page = turns
        .slice(0, 100)
        .toReversed()
        .map((row) => decode(Turn, row));
      send({
        kind: "snapshot",
        seq,
        session,
        turns: page,
        items: page.flatMap((turn) => this.items(turn.id)),
        hasOlder: turns.length > 100,
      });
    } else {
      for (const row of this.db
        .prepare("SELECT body FROM events WHERE session=? AND seq>? ORDER BY seq")
        .iterate(sessionId, afterSeq)) {
        send(decode(StreamItem, row));
      }
    }
    send({ kind: "synced" });
    const listeners = this.listeners.get(sessionId) ?? new Set<Listener>();
    listeners.add(send);
    this.listeners.set(sessionId, listeners);
    return () => {
      listeners.delete(send);
      if (!listeners.size) this.listeners.delete(sessionId);
    };
  }
}

export const event = (value: ChatEvent): Change => ({ kind: "event", event: value });
export const itemUpdate = (item: Item) => event({ type: "item.updated", item });
export const sessionUpdate = (session: ChatSession) => event({ type: "session.updated", session });
export const turnUpdate = (turn: Turn) => event({ type: "turn.updated", turn });

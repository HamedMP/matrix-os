import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

const MAX_SESSIONS = 10_000;
const MAX_PARTS = 20_000;
const MAX_ROW_BYTES = 1024 * 1024;
const MAX_HISTORY_BYTES = 64 * 1024 * 1024;
const SESSION_ID = /^ses_[A-Za-z0-9_-]{1,120}$/;

function parseRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string") return null;
  const record: unknown = JSON.parse(value);
  return record && typeof record === "object" && !Array.isArray(record) ? record as Record<string, unknown> : null;
}

function* legacyText(db: DatabaseSync, id: string): Iterable<string> {
  // Return conversation text and IDs, leaving provider metadata and other payload fields in SQLite.
  const parts = db.prepare(`
    SELECT m.id AS message_id, m.time_created,
           CASE WHEN length(CAST(m.data AS BLOB)) <= ? THEN m.data END AS message_data,
           CASE WHEN length(CAST(p.data AS BLOB)) <= ? THEN p.data END AS part_data
      FROM message AS m
      JOIN part AS p ON p.message_id = m.id AND p.session_id = m.session_id
     WHERE m.session_id = ?
     ORDER BY m.time_created, m.id, p.time_created, p.id
     LIMIT ?
  `);
  let count = 0;
  for (const row of parts.iterate(MAX_ROW_BYTES, MAX_ROW_BYTES, id, MAX_PARTS + 1)) {
    if (++count > MAX_PARTS) throw new RangeError("OpenCode session part limit exceeded");
    const message = parseRecord(row.message_data);
    const part = parseRecord(row.part_data);
    if (!message || !part) throw new Error("Unreadable OpenCode message part");
    if ((message.role !== "user" && message.role !== "assistant") || part.type !== "text" || typeof part.text !== "string") continue;
    yield JSON.stringify({ type: "message", id: row.message_id, createdAt: row.time_created, role: message.role, text: part.text });
  }
}

function* inlineText(db: DatabaseSync, id: string): Iterable<string> {
  const messages = db.prepare(`
    SELECT id, type, time_created,
           CASE WHEN length(CAST(data AS BLOB)) <= ? THEN data END AS data
      FROM session_message
     WHERE session_id = ? AND type IN ('user', 'assistant')
     ORDER BY seq, id LIMIT ?
  `);
  let count = 0;
  for (const row of messages.iterate(MAX_ROW_BYTES, id, MAX_PARTS + 1)) {
    if (++count > MAX_PARTS) throw new RangeError("OpenCode session message limit exceeded");
    const data = parseRecord(row.data);
    if (!data) throw new Error("Unreadable OpenCode inline message");
    const record = { type: "message", id: row.id, createdAt: row.time_created, role: row.type };
    if (row.type === "user" && typeof data.text === "string") {
      yield JSON.stringify({ ...record, text: data.text });
    } else if (row.type === "assistant" && Array.isArray(data.content)) {
      for (const part of data.content) {
        if (part?.type === "text" && typeof part.text === "string") yield JSON.stringify({ ...record, text: part.text });
      }
    } else {
      throw new Error("Invalid OpenCode inline message");
    }
  }
}

function readSession(db: DatabaseSync, id: string, legacy: boolean, inline: boolean): string | null {
  const session = db.prepare(`SELECT id, project_id, time_created FROM session WHERE id = ?`).get(id);
  if (!session) return null;
  // Use one projection per session so a store containing both forms cannot duplicate messages.
  const hasInline = inline && db.prepare(`SELECT id FROM session_message WHERE session_id = ? AND type IN ('user', 'assistant') LIMIT 1`).get(id);
  const messages = hasInline ? inlineText(db, id) : legacy ? legacyText(db, id) : [];
  const lines = [JSON.stringify({ type: "session", id, projectId: session.project_id, createdAt: session.time_created })];
  let bytes = Buffer.byteLength(lines[0]!) + 1;
  for (const line of messages) {
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > MAX_HISTORY_BYTES) return null;
    lines.push(line);
  }
  return lines.length > 1 ? `${lines.join("\n")}\n` : null;
}

function openHistory(path: string) {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  try {
    db.exec("PRAGMA trusted_schema = OFF; BEGIN;");
    const tables = db.prepare(`SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name IN ('session', 'message', 'part', 'session_message')`).all()
      .map(({ name }) => name);
    const legacy = tables.includes("message") && tables.includes("part");
    const inline = tables.includes("session_message");
    if (!tables.includes("session") || (!legacy && !inline)) throw new Error("Unsupported OpenCode history schema");
    return { db, legacy, inline };
  } catch (error: unknown) {
    db.close();
    throw error;
  }
}

if (parentPort) {
  const port = parentPort;
  // The host verifies the fixed owner-home path before creating this worker.
  const { db, legacy, inline } = openHistory(String(workerData));
  port.once("close", () => db.close());
  port.on("message", (sessionId: unknown) => {
    try {
      if (sessionId === null) {
        const rows = db.prepare(`SELECT id FROM session ORDER BY time_updated DESC, id LIMIT ?`).all(MAX_SESSIONS);
        port.postMessage(rows.flatMap(({ id }) => typeof id === "string" && SESSION_ID.test(id) ? [id] : []));
      } else {
        port.postMessage(typeof sessionId === "string" && SESSION_ID.test(sessionId) ? readSession(db, sessionId, legacy, inline) : null);
      }
    } catch (error: unknown) {
      if (sessionId === null) throw error;
      // One unreadable session does not block the rest of the approved batch.
      console.warn("[setup-import] OpenCode session skipped:", error instanceof Error ? error.name : "unknown");
      port.postMessage(null);
    }
  });
}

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

function readSession(db: DatabaseSync, id: string): string | null {
  const session = db.prepare(`SELECT id, project_id, time_created FROM session WHERE id = ?`).get(id);
  if (!session) return null;
  const lines = [JSON.stringify({ type: "session", id, projectId: session.project_id, createdAt: session.time_created })];
  let bytes = Buffer.byteLength(lines[0]!) + 1;
  let count = 0;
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
  for (const row of parts.iterate(MAX_ROW_BYTES, MAX_ROW_BYTES, id, MAX_PARTS + 1)) {
    if (++count > MAX_PARTS) return null;
    const message = parseRecord(row.message_data);
    const part = parseRecord(row.part_data);
    if (!message || !part) return null;
    if ((message.role !== "user" && message.role !== "assistant") || part.type !== "text" || typeof part.text !== "string") continue;
    const line = JSON.stringify({ type: "message", id: row.message_id, createdAt: row.time_created, role: message.role, text: part.text });
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > MAX_HISTORY_BYTES) return null;
    lines.push(line);
  }
  return lines.length > 1 ? `${lines.join("\n")}\n` : null;
}

function openHistory(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  try {
    db.exec("PRAGMA trusted_schema = OFF; BEGIN;");
    const tables = db.prepare(`SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name IN ('session', 'message', 'part')`).all();
    if (tables.length !== 3) throw new Error("Unsupported OpenCode history schema");
    return db;
  } catch (error: unknown) {
    db.close();
    throw error;
  }
}

if (parentPort) {
  const port = parentPort;
  // The host verifies the fixed owner-home path before creating this worker.
  const db = openHistory(String(workerData));
  port.once("close", () => db.close());
  port.on("message", (sessionId: unknown) => {
    try {
      if (sessionId === null) {
        const rows = db.prepare(`SELECT id FROM session ORDER BY time_updated DESC, id LIMIT ?`).all(MAX_SESSIONS);
        port.postMessage(rows.flatMap(({ id }) => typeof id === "string" && SESSION_ID.test(id) ? [id] : []));
      } else {
        port.postMessage(typeof sessionId === "string" && SESSION_ID.test(sessionId) ? readSession(db, sessionId) : null);
      }
    } catch (error: unknown) {
      if (sessionId === null) throw error;
      // One unreadable session does not block the rest of the approved batch.
      console.warn("[setup-import] OpenCode session skipped:", error instanceof Error ? error.name : "unknown");
      port.postMessage(null);
    }
  });
}

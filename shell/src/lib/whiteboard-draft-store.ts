import {
  MAX_WHITEBOARD_DRAFT_BYTES,
  MAX_WHITEBOARD_DRAFT_REQUEST_BYTES,
  MAX_WHITEBOARD_DRAFTS,
  WhiteboardDraftHeaderSchema,
  WhiteboardDraftRecordSchema,
  WhiteboardDraftRequestSchema,
  type WhiteboardDraftHeader,
} from "@matrix-os/contracts/whiteboard-drafts";

const DATABASE = "matrix-whiteboard-drafts";
const HEADERS = "headers";
const PAYLOADS = "payloads";
const VALID_ACTOR = /^[A-Za-z0-9_-]{1,256}$/;

export function whiteboardDraftScope(actorId: string | undefined, gateway: string): string | null {
  if (!actorId || !VALID_ACTOR.test(actorId)) return null;
  const url = new URL(gateway);
  return JSON.stringify([actorId, url.origin, url.pathname]);
}

function database(indexed: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexed.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(HEADERS);
      request.result.createObjectStore(PAYLOADS);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Draft transaction aborted"));
  });
}

function decodeHeaders(raw: unknown[]): WhiteboardDraftHeader[] {
  return raw.flatMap((row) => {
    const parsed = WhiteboardDraftHeaderSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  }).sort((left, right) => right.updatedAt - left.updatedAt);
}

async function transact(
  transaction: IDBTransaction, scope: string, request: ReturnType<typeof WhiteboardDraftRequestSchema.parse>,
): Promise<unknown> {
  const headers = transaction.objectStore(HEADERS);
  const payloads = transaction.objectStore(PAYLOADS);
  const scopeRange = IDBKeyRange.bound([scope, ""], [scope, "\uffff"]);

  switch (request.action) {
    case "list":
      return { drafts: decodeHeaders(await result(headers.getAll(scopeRange, MAX_WHITEBOARD_DRAFTS))) };
    case "read": {
      const key = [scope, request.draftId];
      const [header, payload] = await Promise.all([result(headers.get(key)), result(payloads.get(key))]);
      const record = WhiteboardDraftRecordSchema.safeParse({ ...header, payload });
      return { draft: record.success ? record.data : null };
    }
    case "put": {
      const { payload, ...fields } = request.draft;
      const key = [scope, fields.draftId];
      // The count and writes share a read-write transaction across browser tabs.
      const [existing, count] = await Promise.all([result(headers.getKey(key)), result(headers.count(scopeRange))]);
      if (existing === undefined && count >= MAX_WHITEBOARD_DRAFTS) return { ok: false };
      headers.put({ ...fields, updatedAt: Date.now() }, key);
      payloads.put(payload, key);
      return { ok: true };
    }
    case "remove": {
      const key = [scope, request.draftId];
      const existing = WhiteboardDraftHeaderSchema.safeParse(await result(headers.get(key)));
      if (!existing.success || existing.data.revision !== request.revision) return { ok: false };
      headers.delete(key);
      payloads.delete(key);
      return { ok: true };
    }
  }
}

export async function requestWhiteboardDraft(
  indexed: IDBFactory, scope: string, raw: unknown,
): Promise<unknown> {
  const request = WhiteboardDraftRequestSchema.parse(raw);
  if (request.action === "put" && new TextEncoder().encode(request.draft.payload).byteLength > MAX_WHITEBOARD_DRAFT_BYTES) {
    throw new Error("Draft is too large");
  }
  const db = await database(indexed);
  try {
    const transaction = db.transaction([HEADERS, PAYLOADS],
      request.action === "put" || request.action === "remove" ? "readwrite" : "readonly");
    const [value] = await Promise.all([transact(transaction, scope, request), committed(transaction)]);
    return value;
  } finally {
    db.close();
  }
}

export function parseWhiteboardDraftBridgePayload(raw: unknown): string {
  if (!raw || typeof raw !== "object") throw new Error("Invalid draft request");
  const { init } = raw as { init?: { method?: unknown; body?: unknown } };
  if (init?.method !== "POST" || typeof init.body !== "string" || init.body.length > MAX_WHITEBOARD_DRAFT_REQUEST_BYTES
    || new TextEncoder().encode(init.body).byteLength > MAX_WHITEBOARD_DRAFT_REQUEST_BYTES) {
    throw new Error("Invalid draft request");
  }
  return init.body;
}

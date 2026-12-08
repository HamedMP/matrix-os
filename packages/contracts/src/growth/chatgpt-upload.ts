/**
 * The one ChatGPT export upload flow (spec 2793 D2, R-IMP-3/4), shared by the
 * CLI, the web import panel and Electron: begin, send 8 MiB parts to the Main
 * computer's gateway, complete, then poll the import until it ends. Each
 * caller supplies only its transport and how to read a byte range, so the
 * steps, limits and error handling exist once.
 */

export const CHATGPT_IMPORT_PATH = "/api/chats/imports/chatgpt";
export const CLAUDE_IMPORT_PATH = "/api/chats/imports/claude";
export const GEMINI_IMPORT_PATH = "/api/chats/imports/gemini";

/** The gateway route for each uploadable export kind. */
export const EXPORT_IMPORT_PATHS = { chatgpt_export: CHATGPT_IMPORT_PATH, claude_export: CLAUDE_IMPORT_PATH, gemini_takeout: GEMINI_IMPORT_PATH } as const;
export type UploadableExportKind = keyof typeof EXPORT_IMPORT_PATHS;

export type ChatGptImportState = "done" | "failed" | "cancelled";

export interface ChatGptImportResult {
  jobId: string;
  state: ChatGptImportState;
  imported: number;
  deduplicated: number;
  failed: number;
  errorCode?: string;
}

export type ChatGptUploadProgress =
  | { phase: "uploading"; sentBytes: number; totalBytes: number }
  | { phase: "importing"; imported: number };

/** Stable codes only; callers map them to copy through an allowlist. */
export class ChatGptUploadError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ChatGptUploadError";
  }
}

export interface ChatGptUploadTransport {
  /** JSON request to the gateway. Throws ChatGptUploadError (with the response's `code` when it has one) on failure. */
  json(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<Record<string, unknown>>;
  /** Sends one part's bytes with PUT. Throws ChatGptUploadError on failure. */
  putPart(path: string, bytes: Uint8Array | Blob): Promise<void>;
}

const JOB_ID = /^[a-f0-9]{32}$/;
const MAX_WAIT_MS = 2 * 60 * 60_000;
const UPLOAD_CODES = new Set(["import_too_large", "import_disk_full", "import_invalid_archive", "busy", "unauthorized", "unavailable", "invalid_request", "not_found", "cancelled", "timeout", "source_changed"]);

/** Keeps only known codes, so provider or path text never reaches a caller's UI. */
export function chatGptUploadErrorCode(error: unknown): string {
  if (error instanceof ChatGptUploadError && UPLOAD_CODES.has(error.code)) return error.code;
  return "unavailable";
}

export async function runChatGptExportUpload(input: {
  size: number;
  /** The export's import route (default ChatGPT). */
  path?: string;
  readPart(start: number, end: number): Promise<Uint8Array | Blob>;
  transport: ChatGptUploadTransport;
  signal?: AbortSignal;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (progress: ChatGptUploadProgress) => void;
}): Promise<ChatGptImportResult> {
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  const now = input.now ?? Date.now;
  const aborted = () => {
    if (input.signal?.aborted) throw new ChatGptUploadError("cancelled");
  };
  if (!Number.isSafeInteger(input.size) || input.size <= 0) throw new ChatGptUploadError("invalid_request");
  const route = input.path ?? CHATGPT_IMPORT_PATH;
  if (!(Object.values(EXPORT_IMPORT_PATHS) as string[]).includes(route)) throw new ChatGptUploadError("invalid_request");
  const begun = await input.transport.json("POST", route, { sizeBytes: input.size });
  const jobId = String(begun.jobId);
  const partBytes = Number(begun.partBytes);
  const partCount = Number(begun.partCount);
  if (!JOB_ID.test(jobId) || !Number.isSafeInteger(partBytes) || partBytes <= 0 || partCount !== Math.ceil(input.size / partBytes)) {
    throw new ChatGptUploadError("unavailable");
  }
  const job = `${route}/${jobId}`;
  try {
    for (let index = 0; index < partCount; index += 1) {
      aborted();
      const start = index * partBytes;
      const end = Math.min(input.size, start + partBytes);
      const bytes = await input.readPart(start, end);
      const length = bytes instanceof Uint8Array ? bytes.byteLength : bytes.size;
      if (length !== end - start) throw new ChatGptUploadError("source_changed");
      await input.transport.putPart(`${job}/parts/${index}`, bytes);
      input.onProgress?.({ phase: "uploading", sentBytes: end, totalBytes: input.size });
    }
    aborted();
    await input.transport.json("POST", `${job}/complete`);
  } catch (error: unknown) {
    // Leave nothing staged on the computer when the upload stops.
    await input.transport.json("DELETE", job).catch((cleanup: unknown) => {
      void cleanup;
    });
    throw error;
  }
  const started = now();
  for (;;) {
    aborted();
    const status = await input.transport.json("GET", job);
    if (status.state === "done" || status.state === "failed" || status.state === "cancelled") {
      return {
        jobId, state: status.state, imported: Number(status.imported) || 0, deduplicated: Number(status.deduplicated) || 0,
        failed: Number(status.failed) || 0, ...(typeof status.errorCode === "string" ? { errorCode: status.errorCode } : {}),
      };
    }
    input.onProgress?.({ phase: "importing", imported: Number(status.imported) || 0 });
    if (now() - started > MAX_WAIT_MS) throw new ChatGptUploadError("timeout");
    await sleep(input.pollMs ?? 1_000);
  }
}

/** A fetch transport for the CLI and the web panel (timeouts on every call). */
export function createFetchChatGptUploadTransport(options: {
  baseUrl: string;
  headers?: () => Record<string, string>;
  credentials?: RequestCredentials;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): ChatGptUploadTransport {
  const doFetch = options.fetchImpl ?? fetch;
  const signalFor = (ms: number) => AbortSignal.any([AbortSignal.timeout(ms), ...(options.signal ? [options.signal] : [])]);
  const url = (path: string) => new URL(path, options.baseUrl);
  async function send(method: string, path: string, init: { body?: BodyInit; contentType?: string }, timeoutMs: number): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await doFetch(url(path), {
        method, redirect: "error", signal: signalFor(timeoutMs), ...(options.credentials ? { credentials: options.credentials } : {}),
        headers: { ...(options.headers?.() ?? {}), ...(init.contentType ? { "content-type": init.contentType } : {}) },
        ...(init.body === undefined ? {} : { body: init.body }),
      });
    } catch (error: unknown) {
      throw new ChatGptUploadError(options.signal?.aborted ? "cancelled" : error instanceof Error && error.name === "TimeoutError" ? "timeout" : "unavailable");
    }
    let body: Record<string, unknown> = {};
    if (response.status !== 204) {
      const text = await response.text().catch((error: unknown) => {
        void error;
        return "";
      });
      if (text.length > 64 * 1024) throw new ChatGptUploadError("unavailable");
      try {
        const parsed: unknown = text ? JSON.parse(text) : {};
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
      } catch (error: unknown) {
        void error;
      }
    }
    if (!response.ok) throw new ChatGptUploadError(typeof body.code === "string" ? body.code : "unavailable");
    return body;
  }
  return {
    json: (method, path, body) => send(method, path, body === undefined ? {} : { body: JSON.stringify(body), contentType: "application/json" }, 15_000),
    async putPart(path, bytes) {
      await send("PUT", path, { body: bytes as BodyInit, contentType: "application/octet-stream" }, 120_000);
    },
  };
}

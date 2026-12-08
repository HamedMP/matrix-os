/**
 * Uploads a ChatGPT export `.zip` to the owner's Main computer and waits for
 * the import (spec 2793 D2, R-IMP-3/4). Bytes go straight to the computer's
 * gateway in 8 MiB parts and are staged on its disk; they never pass through
 * Matrix's object store.
 */
import { open, stat } from "node:fs/promises";

export interface ChatGptImportResult {
  jobId: string;
  state: "done" | "failed" | "cancelled";
  imported: number;
  deduplicated: number;
  failed: number;
  errorCode?: string;
}

export class ChatGptUploadError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ChatGptUploadError";
  }
}

const PART_TIMEOUT_MS = 120_000;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_WAIT_MS = 2 * 60 * 60_000;

export async function uploadChatGptExport(input: {
  path: string;
  gatewayUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  pollMs?: number;
  onProgress?: (progress: { phase: "uploading"; sentBytes: number; totalBytes: number } | { phase: "importing"; imported: number }) => void;
}): Promise<ChatGptImportResult> {
  const doFetch = input.fetchImpl ?? fetch;
  const base = new URL("/api/chats/imports/chatgpt", input.gatewayUrl);
  const headers = { authorization: `Bearer ${input.token}` };
  const signalFor = (ms: number) => AbortSignal.any([AbortSignal.timeout(ms), ...(input.signal ? [input.signal] : [])]);

  async function call(url: URL, init: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Record<string, unknown>> {
    const response = await doFetch(url, { ...init, headers: { ...headers, ...(init.headers ?? {}) }, signal: signalFor(timeoutMs) });
    const body = response.status === 204 ? {} : await response.json().catch((error: unknown) => {
      void error;
      return {};
    }) as Record<string, unknown>;
    if (!response.ok) throw new ChatGptUploadError(typeof body.code === "string" ? body.code : "unavailable");
    return body;
  }

  const { size } = await stat(input.path);
  if (size <= 0) throw new ChatGptUploadError("invalid_request");
  const begun = await call(base, { method: "POST", body: JSON.stringify({ sizeBytes: size }), headers: { "content-type": "application/json" } });
  const jobId = String(begun.jobId);
  const partBytes = Number(begun.partBytes);
  const partCount = Number(begun.partCount);
  if (!/^[a-f0-9]{32}$/.test(jobId) || !Number.isSafeInteger(partBytes) || partBytes <= 0 || !Number.isSafeInteger(partCount)) {
    throw new ChatGptUploadError("unavailable");
  }
  const jobUrl = (suffix = "") => new URL(`/api/chats/imports/chatgpt/${jobId}${suffix}`, input.gatewayUrl);
  try {
    const handle = await open(input.path, "r");
    try {
      for (let index = 0; index < partCount; index += 1) {
        const length = Math.min(partBytes, size - index * partBytes);
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, index * partBytes);
        if (bytesRead !== length) throw new ChatGptUploadError("source_changed");
        await call(jobUrl(`/parts/${index}`), { method: "PUT", body: buffer, headers: { "content-type": "application/octet-stream" } }, PART_TIMEOUT_MS);
        input.onProgress?.({ phase: "uploading", sentBytes: index * partBytes + length, totalBytes: size });
      }
    } finally {
      await handle.close();
    }
    await call(jobUrl("/complete"), { method: "POST" }, PART_TIMEOUT_MS);
  } catch (error: unknown) {
    // Leave nothing staged on the computer when the upload stops.
    await call(jobUrl(), { method: "DELETE" }).catch((cleanup: unknown) => {
      void cleanup;
    });
    throw error;
  }
  const started = Date.now();
  for (;;) {
    if (input.signal?.aborted) throw new ChatGptUploadError("cancelled");
    const status = await call(jobUrl(), { method: "GET" });
    const state = status.state;
    if (state === "done" || state === "failed" || state === "cancelled") {
      return {
        jobId, state, imported: Number(status.imported) || 0, deduplicated: Number(status.deduplicated) || 0, failed: Number(status.failed) || 0,
        ...(typeof status.errorCode === "string" ? { errorCode: status.errorCode } : {}),
      };
    }
    input.onProgress?.({ phase: "importing", imported: Number(status.imported) || 0 });
    if (Date.now() - started > MAX_WAIT_MS) throw new ChatGptUploadError("timeout");
    await new Promise((resolve) => setTimeout(resolve, input.pollMs ?? 1_000));
  }
}

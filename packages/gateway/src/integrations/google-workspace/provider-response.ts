import { MAX_APP_RESPONSE_CHUNKS } from "@matrix-os/contracts";
import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";

class GoogleWorkspaceReplyError extends Error {
  constructor() {
    super("Google Workspace reply unavailable");
  }
}

export function discardGoogleWorkspaceBody(body: ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array> | null): void {
  void body?.cancel().catch((error: unknown) => {
    if (error instanceof Error) console.warn("[google-workspace] Reply cancellation failed");
  });
}

/** Callers decide which HTTP statuses can be read and provide the request deadline. */
export async function readGoogleWorkspaceJson(response: Response, maxBytes: number, signal: AbortSignal): Promise<unknown> {
  const length = response.headers.get("content-length");
  if (!response.body || signal.aborted || (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes))) {
    discardGoogleWorkspaceBody(response.body);
    throw new GoogleWorkspaceReplyError();
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await withinIntegrationDeadline(() => reader.read(), signal);
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > maxBytes || chunks.length >= MAX_APP_RESPONSE_CHUNKS) throw new GoogleWorkspaceReplyError();
      chunks.push(next.value);
    }
    signal.throwIfAborted();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes))) as unknown;
  } catch (error: unknown) {
    discardGoogleWorkspaceBody(reader);
    if (error instanceof GoogleWorkspaceReplyError) throw error;
    throw new GoogleWorkspaceReplyError();
  } finally {
    reader.releaseLock();
  }
}

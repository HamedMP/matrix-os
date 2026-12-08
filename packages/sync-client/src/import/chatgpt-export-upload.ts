/**
 * `matrix chats import chatgpt`: reads the export from disk and runs the
 * shared upload flow against the Main computer's gateway (spec 2793 D2,
 * R-IMP-3/4). Bytes go only to the owner's computer.
 */
import { open, stat } from "node:fs/promises";
import {
  createFetchChatGptUploadTransport, EXPORT_IMPORT_PATHS, runChatGptExportUpload, type ChatGptImportResult, type ChatGptUploadProgress,
  type UploadableExportKind,
} from "@matrix-os/contracts/growth";

export type { ChatGptImportResult } from "@matrix-os/contracts/growth";

export async function uploadChatGptExport(input: {
  path: string;
  /** Which export the file is (default ChatGPT). */
  kind?: UploadableExportKind;
  gatewayUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  pollMs?: number;
  onProgress?: (progress: ChatGptUploadProgress) => void;
}): Promise<ChatGptImportResult> {
  const { size } = await stat(input.path);
  const handle = await open(input.path, "r");
  try {
    return await runChatGptExportUpload({
      size, signal: input.signal, path: EXPORT_IMPORT_PATHS[input.kind ?? "chatgpt_export"], ...(input.pollMs === undefined ? {} : { pollMs: input.pollMs }), ...(input.onProgress ? { onProgress: input.onProgress } : {}),
      transport: createFetchChatGptUploadTransport({
        baseUrl: input.gatewayUrl, headers: () => ({ authorization: `Bearer ${input.token}` }),
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}), ...(input.signal ? { signal: input.signal } : {}),
      }),
      async readPart(start, end) {
        const buffer = Buffer.alloc(end - start);
        const { bytesRead } = await handle.read(buffer, 0, end - start, start);
        return bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead);
      },
    });
  } finally {
    await handle.close();
  }
}

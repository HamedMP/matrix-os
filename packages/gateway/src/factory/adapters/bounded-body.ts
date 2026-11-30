/**
 * Read a platform response body as text, at most `maxBytes`. Past the cap the
 * stream is cancelled and the result is null, so a large or faulty answer is
 * never buffered whole.
 */
export async function readBoundedText(response: Response, maxBytes: number, log: (message: string) => void): Promise<string | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await cancelBody(response, log);
    return null;
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch((error: unknown) => log(`body cancel failed: ${error instanceof Error ? error.name : "UnknownError"}`));
        return null;
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size).toString("utf8");
}

export async function cancelBody(response: Response, log: (message: string) => void): Promise<void> {
  await response.body?.cancel().catch((error: unknown) => log(`body cancel failed: ${error instanceof Error ? error.name : "UnknownError"}`));
}

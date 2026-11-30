/** A response whose body keeps streaming 1 KiB chunks, recording how much was read and whether it was cancelled. */
export function endlessResponse(status = 200): { response: Response; stats: { pulledBytes: number; cancelled: boolean } } {
  const stats = { pulledBytes: 0, cancelled: false };
  const chunk = new TextEncoder().encode("x".repeat(1024));
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (stats.pulledBytes >= 8 * 1024 * 1024) { controller.close(); return; }
      stats.pulledBytes += chunk.byteLength;
      controller.enqueue(chunk);
    },
    cancel() { stats.cancelled = true; },
  });
  return { response: new Response(body, { status }), stats };
}

/** Thrown when a board response is larger than its reader allows. */
export class BoardResponseTooLargeError extends Error {
  constructor() {
    super("Board response too large");
    this.name = "BoardResponseTooLargeError";
  }
}

/**
 * Reads a response body as text, counting bytes as they arrive and cancelling
 * the stream once `maxBytes` is passed, so an oversized reply never sits in memory whole.
 */
export async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch((error: unknown) => {
        console.warn("[message-board] could not cancel an oversized response:", error instanceof Error ? error.name : "UnknownError");
      });
      throw new BoardResponseTooLargeError();
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

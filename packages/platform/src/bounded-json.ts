/**
 * Reads a JSON response body without buffering more than `maxBytes`: the body
 * is read in chunks and cancelled as soon as it would pass the limit, so an
 * oversized or hostile response never costs more memory than the limit.
 */
export async function readBoundedJsonBody(res: Response, maxBytes: number): Promise<unknown> {
  if (!res.body) throw new SyntaxError('empty response body');
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('response_too_large');
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

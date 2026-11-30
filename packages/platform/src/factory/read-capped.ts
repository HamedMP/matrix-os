/** Reads a response body as text, or null once it passes `maxBytes`; counted as it streams since chunked bodies lack Content-Length. */
export async function readCappedText(response: Response, maxBytes: number): Promise<string | null> {
  if (Number(response.headers.get("content-length") ?? "0") > maxBytes) { await response.body?.cancel(); return null; }
  const reader = response.body?.getReader(), chunks: Uint8Array[] = [];
  for (let next = await reader?.read(), total = 0; reader && next && !next.done; next = await reader.read()) {
    if ((total += next.value.byteLength) > maxBytes) { await reader.cancel(); return null; }
    chunks.push(next.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

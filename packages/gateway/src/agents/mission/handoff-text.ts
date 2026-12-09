/** Apply the caller's source redactor before taking a UTF-8 excerpt. */
export type RedactHandoffText = (text: string) => string;

export function limitUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes - Buffer.byteLength("…");
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.toString("utf8", 0, end) + "…";
}

export function handoffExcerpt(source: string, redact: RedactHandoffText, maxBytes: number): string {
  return limitUtf8(redact(source), maxBytes);
}

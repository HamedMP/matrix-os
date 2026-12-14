/** A `clientRequestId` for idempotent writes (8–64 chars of [A-Za-z0-9_-]). */
export function randomRequestId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

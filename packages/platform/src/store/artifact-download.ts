import { STORE_ARTIFACT_JSON_MAX_BYTES, StoreError } from '@matrix-os/contracts/store';

/** Artifact downloads one platform instance serves at once, across all computers. */
export const STORE_DOWNLOADS_MAX = 16;
/** Downloads one owner has at once (all their computers together). */
export const STORE_DOWNLOADS_PER_OWNER = 2;
/** A download that has not finished by then is ended; a computer waits 30 s for one. */
export const STORE_DOWNLOAD_TIMEOUT_MS = 60_000;
/** Artifact bytes encoded per chunk of the answer: a multiple of 3, so base64 chunks join cleanly. */
const ENCODE_BYTES = 48 * 1024;

/**
 * Admission for artifact downloads, per platform instance. A download holds its place from the
 * moment it is admitted until its answer ends (read to the end, abandoned, failed or timed out).
 * - `perOwner` downloads per owner at a time (`busy`), so one owner cannot hold every place.
 * - `max` downloads in total; over it the caller gets `unavailable` and retries shortly.
 * A download is streamed (signedArtifactBody), so a place costs a few chunks of memory, not an
 * artifact: `max` places bound what all downloads hold together.
 */
export function createDownloadAdmission(max = STORE_DOWNLOADS_MAX, perOwner = STORE_DOWNLOADS_PER_OWNER) {
  const owners = new Map<string, number>(); // At most `max` entries; an entry leaves with its owner's last download.
  let active = 0;
  return (ownerId: string): (() => void) => {
    const mine = owners.get(ownerId) ?? 0;
    if (mine >= perOwner) throw new StoreError('busy');
    if (active >= max) throw new StoreError('unavailable');
    owners.set(ownerId, mine + 1);
    active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active -= 1;
      const left = (owners.get(ownerId) ?? 1) - 1;
      if (left > 0) owners.set(ownerId, left); else owners.delete(ownerId);
    };
  };
}

/**
 * The signed artifact answer (StoreSignedArtifactSchema) as a stream: the signed fields, then
 * `artifactBase64` encoded from `bytes` 48 KB at a time, read only as fast as the computer takes
 * it. Nothing is buffered ahead, so this holds one chunk of the artifact at a time.
 *
 * It ends in exactly one way, and `onEnd` runs once then: read to the end, cancelled by the
 * reader (the computer went away), a failed or oversized read, or the deadline. Every end but the
 * first also cancels `bytes`. A cut-short answer is not valid JSON, and a computer checks the
 * artifact's sha256 and signature, so a partial artifact is never installed.
 */
export function signedArtifactBody(signed: Record<string, unknown>, bytes: ReadableStream<Uint8Array>, options: { timeoutMs: number; onEnd(): void }): ReadableStream<Uint8Array> {
  const reader = bytes.getReader();
  const encoder = new TextEncoder();
  let unread: Buffer = Buffer.alloc(0);
  let total = 0;
  let started = false;
  let ended = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const end = (reason?: unknown) => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    options.onEnd();
    if (reason === undefined) return;
    void reader.cancel(reason).catch((error: unknown) =>
      console.warn('[store] artifact download cleanup failed', error instanceof Error ? error.name : 'UnknownError'));
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      timer = setTimeout(() => {
        const error = new StoreError('unavailable');
        end(error);
        controller.error(error);
      }, options.timeoutMs);
      timer.unref?.();
    },
    async pull(controller) {
      try {
        if (!started) {
          started = true;
          controller.enqueue(encoder.encode(`${JSON.stringify(signed).slice(0, -1)},"artifactBase64":"`));
          return;
        }
        // Fewer than 3 bytes cannot be encoded without padding in the middle of the value.
        while (unread.length < 3) {
          const part = await reader.read();
          if (ended) return;
          if (part.done) {
            controller.enqueue(encoder.encode(`${unread.toString('base64')}"}`));
            controller.close();
            end();
            return;
          }
          total += part.value.byteLength;
          if (total > STORE_ARTIFACT_JSON_MAX_BYTES) throw new StoreError('too_large');
          unread = unread.length === 0 ? Buffer.from(part.value.buffer, part.value.byteOffset, part.value.byteLength) : Buffer.concat([unread, part.value]);
        }
        const take = Math.min(ENCODE_BYTES, unread.length - unread.length % 3);
        controller.enqueue(Buffer.from(unread.toString('base64', 0, take), 'latin1'));
        unread = unread.subarray(take);
      } catch (error) {
        if (ended) return;
        end(error);
        controller.error(error);
      }
    },
    cancel(reason) { end(reason ?? new StoreError('unavailable')); },
  }, { highWaterMark: 0 });
}

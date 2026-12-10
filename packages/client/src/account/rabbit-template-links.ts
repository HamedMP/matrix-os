import { ShareLinkSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";

const PATH = "/api/store/v2/rabbit-templates/links";
const PAGE_SIZE = 25;
const MAX_PAGE_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;

// Slugs identify rows and revoke requests. Interpret the continuation only as a cursor.
const slugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/);
const cursorSchema = z.string().min(1).max(1024);
const pageSchema = z.strictObject({
  links: z.array(ShareLinkSchema.extend({
    kind: z.literal("rabbit_template"),
    id: slugSchema,
    access: z.enum(["Team", "Public", "Public · Sign-in required"]),
    views: z.null(),
  })).max(PAGE_SIZE),
  nextCursor: cursorSchema.optional(),
});

const unavailable = () => new Error("Rabbit template links are unavailable");

async function readPage(response: Response): Promise<z.infer<typeof pageSchema>> {
  const reader = response.body?.getReader();
  if (!reader) throw unavailable();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_PAGE_BYTES) {
        await reader.cancel();
        throw unavailable();
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return pageSchema.parse(JSON.parse(text + decoder.decode()));
  } catch (error: unknown) {
    if (error instanceof SyntaxError || error instanceof z.ZodError) throw unavailable();
    throw error;
  }
}

export function createRabbitTemplateLinks({ origin, session, fetchImpl }: {
  origin: string;
  session: { isCurrent(): boolean; token(): Promise<string> };
  fetchImpl?: typeof fetch;
}) {
  const url = new URL(PATH, origin).href;
  const requireCurrent = () => { if (!session.isCurrent()) throw unavailable(); };

  async function request(target: string, method: "GET" | "DELETE", expectedStatus: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    requireCurrent();
    const token = await session.token();
    signal?.throwIfAborted();
    requireCurrent();
    const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const response = await (fetchImpl ?? globalThis.fetch)(target, {
      method,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
    });
    if (response.status !== expectedStatus || !session.isCurrent() || signal?.aborted) {
      await response.body?.cancel();
      signal?.throwIfAborted();
      throw unavailable();
    }
    return response;
  }

  return {
    async list({ cursor, signal }: { cursor?: string; signal: AbortSignal }) {
      const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (cursor !== undefined) {
        if (!cursorSchema.safeParse(cursor).success) throw unavailable();
        query.set("cursor", cursor);
      }
      const page = await readPage(await request(`${url}?${query}`, "GET", 200, signal));
      signal.throwIfAborted();
      requireCurrent();
      return page;
    },
    async revoke(id: string) {
      if (!slugSchema.safeParse(id).success) throw unavailable();
      await request(`${url}/${encodeURIComponent(id)}`, "DELETE", 204);
    },
  };
}

import {
  BrainAskResultSchema, BrainBacklinksSchema, BrainDailyResponseSchema, BrainLinkMentionsResultSchema, BrainNoteSchema, BrainSearchResponseSchema,
  BrainStatusSchema, BrainTreePageSchema, BrainWriteNoteResultSchema,
  type BrainAskResult, type BrainBacklinks, type BrainNote, type BrainSearchResponse, type BrainStatus, type BrainTreePage, type BrainWriteNoteResult,
} from "@matrix-os/contracts/brain";
import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";
import { jsonOrNull } from "@/platform/json";

/**
 * The computer's Brain routes (gateway `/api/brain/*`, WS-7). No `brain.*` SDK namespace yet: same-origin
 * fetch with the client's bearer, a deadline, and the shared contracts. Errors carry a status only.
 * A 409 save carries the note as it is now, so the editor can offer to reload.
 */
export class BrainApiError extends Error {
  constructor(readonly status: number, readonly current: BrainNote | null = null) {
    super(status === 0 ? "Brain unreachable" : `Brain answered ${status}`);
    this.name = "BrainApiError";
  }
}

const TIMEOUT_MS = 10_000;
const ASK_TIMEOUT_MS = 90_000;

async function request<S extends z.ZodType>(schema: S, path: string, init: { method?: "GET" | "POST" | "PUT"; body?: unknown; timeoutMs?: number } = {}): Promise<z.output<S>> {
  let response: Response;
  try {
    const token = await currentBearer();
    response = await fetch(path, {
      method: init.method ?? "GET",
      headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS),
    });
  } catch (error: unknown) {
    console.warn("[brain] request failed", path.split("?")[0], error instanceof Error ? error.name : "UnknownError");
    throw new BrainApiError(0);
  }
  if (response.status === 409) {
    const body: unknown = await jsonOrNull(response, "brain");
    const current = z.object({ current: BrainNoteSchema.nullable() }).safeParse(body);
    throw new BrainApiError(409, current.success ? current.data.current : null);
  }
  if (!response.ok) throw new BrainApiError(response.status);
  let body: unknown;
  try {
    body = await response.json();
  } catch (error: unknown) {
    console.warn("[brain] reply was not JSON", path.split("?")[0], error instanceof Error ? error.name : "UnknownError");
    throw new BrainApiError(502);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    console.warn("[brain] reply did not match the contract", path.split("?")[0]);
    throw new BrainApiError(502);
  }
  return parsed.data;
}

const q = (params: Record<string, string>) => new URLSearchParams(params).toString();

export const brainApi = {
  status(): Promise<BrainStatus> {
    return request(BrainStatusSchema, "/api/brain/status");
  },
  tree(dir: string): Promise<BrainTreePage> {
    return request(BrainTreePageSchema, `/api/brain/vault/tree?${q({ dir })}`);
  },
  note(path: string): Promise<BrainNote> {
    return request(BrainNoteSchema, `/api/brain/notes?${q({ path })}`);
  },
  /** `baseEtag: null` creates and fails if the note exists; otherwise saves over exactly that version. */
  save(path: string, content: string, baseEtag: string | null): Promise<BrainWriteNoteResult> {
    return request(BrainWriteNoteResultSchema, "/api/brain/notes", { method: "PUT", body: { path, content, baseEtag } });
  },
  backlinks(path: string): Promise<BrainBacklinks> {
    return request(BrainBacklinksSchema, `/api/brain/notes/backlinks?${q({ path })}`);
  },
  linkMentions(sourcePath: string, targetPath: string, baseEtag: string): Promise<unknown> {
    return request(BrainLinkMentionsResultSchema, "/api/brain/notes/link-mentions", { method: "POST", body: { sourcePath, targetPath, baseEtag } });
  },
  search(query: string): Promise<BrainSearchResponse> {
    return request(BrainSearchResponseSchema, `/api/brain/search?${q({ q: query, limit: "30" })}`);
  },
  ask(question: string, notePath: string | null): Promise<BrainAskResult> {
    const scope = notePath ? { kind: "note", path: notePath } : { kind: "all" };
    return request(BrainAskResultSchema, "/api/brain/ask", { method: "POST", body: { question, scope }, timeoutMs: ASK_TIMEOUT_MS });
  },
  /** Today's daily note: read it, and make it from the template the first time (POST is idempotent). */
  async daily(date: string): Promise<BrainNote> {
    const day = await request(BrainDailyResponseSchema, `/api/brain/daily/${encodeURIComponent(date)}`);
    if (day.note) return day.note;
    const opened = await request(BrainDailyResponseSchema, `/api/brain/daily/${encodeURIComponent(date)}`, { method: "POST", body: {} });
    if (!opened.note) throw new BrainApiError(502);
    return opened.note;
  },
};

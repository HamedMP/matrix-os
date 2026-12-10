import { FilesTextSearchResultSchema, type FilesTextSearchResult } from "@matrix-os/contracts/files-api";
import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";
import { jsonOrNull } from "@/platform/json";

/**
 * Verify panels read the computer's text search (`/api/files/text-search`, F-16), its projects
 * (`/api/projects`) and its GitHub sign-in (`/api/github/status`). Same-origin fetch with the bearer,
 * a deadline and Zod at the boundary; errors carry a status only.
 */
export class VerifyApiError extends Error {
  constructor(readonly status: number) {
    super(status === 0 ? "Computer unreachable" : `Computer answered ${status}`);
    this.name = "VerifyApiError";
  }
}

async function request<S extends z.ZodType>(schema: S, path: string, signal?: AbortSignal): Promise<z.output<S>> {
  let response: Response;
  try {
    const token = await currentBearer();
    response = await fetch(path, {
      headers: { authorization: `Bearer ${token}` },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
    });
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === "AbortError" && signal?.aborted) throw error;
    console.warn("[verify] request failed", path.split("?")[0], error instanceof Error ? error.name : "UnknownError");
    throw new VerifyApiError(0);
  }
  if (!response.ok) throw new VerifyApiError(response.status);
  const parsed = schema.safeParse(await jsonOrNull(response, "verify"));
  if (!parsed.success) {
    console.warn("[verify] reply did not match the contract", path.split("?")[0]);
    throw new VerifyApiError(502);
  }
  return parsed.data;
}

const ProjectsSchema = z.object({
  projects: z.array(z.object({ name: z.string().min(1).max(120), path: z.string().min(1).max(512), branch: z.string().max(200).nullable().optional() })).max(200),
});
export type VerifyProject = z.infer<typeof ProjectsSchema>["projects"][number];

const GithubStatusSchema = z.object({
  installed: z.boolean(),
  authenticated: z.boolean(),
  user: z.string().max(100).nullable().optional(),
  ready: z.boolean(),
});
export type GithubStatus = z.infer<typeof GithubStatusSchema>;

export interface TextSearchOptions { caseSensitive: boolean; wholeWord: boolean; regex: boolean }

export const verifyApi = {
  async projects(): Promise<VerifyProject[]> {
    return (await request(ProjectsSchema, "/api/projects")).projects;
  },
  textSearch(query: string, path: string, options: TextSearchOptions, signal?: AbortSignal): Promise<FilesTextSearchResult> {
    const params = new URLSearchParams({ q: query, path });
    if (options.caseSensitive) params.set("caseSensitive", "true");
    if (options.wholeWord) params.set("wholeWord", "true");
    if (options.regex) params.set("regex", "true");
    return request(FilesTextSearchResultSchema, `/api/files/text-search?${params.toString()}`, signal);
  },
  github(): Promise<GithubStatus> {
    return request(GithubStatusSchema, "/api/github/status");
  },
};

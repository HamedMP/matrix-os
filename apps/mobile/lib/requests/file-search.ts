import { z } from "zod/v4";

import { gatewayRequestUrl } from "./answers";
import { normalizeFilePath } from "./files";
import { fetchAuthenticatedJson, type RequestToken } from "./http";

const FILE_SEARCH_ERROR = "Search unavailable. Try again.";
/** What the search route accepts; a longer name is cut to this before it is sent. */
export const FILE_SEARCH_QUERY_MAX = 500;
export const FILE_SEARCH_LIMIT = 100;
/** The longest list the route gives. */
export const FILE_SEARCH_MAX_LIMIT = 500;

const FileMatchSchema = z.object({
  path: z.string().min(1).max(4_096),
  name: z.string().min(1).max(512),
  type: z.enum(["file", "directory"]),
}).refine(({ path, name }) => normalizeFilePath(path) === path && path.split("/").at(-1) === name);

const FileSearchResponseSchema = z.object({
  results: z.array(z.unknown()).max(FILE_SEARCH_MAX_LIMIT),
  truncated: z.boolean(),
});

export type FileMatch = z.infer<typeof FileMatchSchema>;

export interface FileSearchResult {
  matches: FileMatch[];
  /** Why there may be more: the list is as long as was asked for, or the computer ran out of time. */
  cutShort: "limit" | "time" | null;
}

/** Files and folders anywhere in the home whose name contains `query`. */
export async function searchFiles(
  token: RequestToken,
  gatewayUrl: string,
  query: string,
  { limit = FILE_SEARCH_LIMIT, signal }: { limit?: number; signal?: AbortSignal } = {},
): Promise<FileSearchResult> {
  const url = gatewayRequestUrl(gatewayUrl, "/api/files/search", { q: query, limit: String(limit) });
  if (!url) throw new Error(FILE_SEARCH_ERROR);
  const { results, truncated } = await fetchAuthenticatedJson({
    url, token, signal, schema: FileSearchResponseSchema, errorMessage: FILE_SEARCH_ERROR,
  });
  const matches = results.flatMap((result) => {
    const parsed = FileMatchSchema.safeParse(result);
    return parsed.success ? [parsed.data] : [];
  });
  return { matches, cutShort: !truncated ? null : results.length >= limit ? "limit" : "time" };
}

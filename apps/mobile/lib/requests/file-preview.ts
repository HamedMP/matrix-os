import { classifyFilePreview, FilePreviewDescriptorSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";

import { fileName, type FilePlace } from "@/lib/computer-files";
import { fetchAuthenticatedAnswer, gatewayRequestUrl } from "@/lib/requests/answers";
import { FILES_UNAVAILABLE_ERROR, isImagePath, normalizeFilePath, servedFileUrl } from "@/lib/requests/files";
import { fetchAuthenticatedResponse, resolveRequestToken, type RequestToken } from "@/lib/requests/http";

const MAX_TEXT_BYTES = 512 * 1024;

const FileStatSchema = z.object({
  type: z.enum(["file", "directory"]),
  size: z.number().int().nonnegative().optional(),
  modified: z.string().max(64),
  mime: z.string().max(128).optional(),
});

export type FilePreview =
  /** Drawn by the native image view, which sends the authorization itself. A new `version` is a new picture. */
  | { kind: "image"; uri: string; authorization: string; version: string }
  | { kind: "text" | "markdown"; content: string }
  /** The path names a folder, which has a screen of its own. */
  | { kind: "folder" }
  | { kind: "unavailable"; reason: "missing" | "too-large" | "unsupported"; size?: number };

interface FileDetails {
  folder: boolean;
  size?: number;
  mime?: string;
  version: string;
}

const MISSING: FilePreview = { kind: "unavailable", reason: "missing" };

/** The addresses that describe a file and hold its content. */
function addresses(gatewayUrl: string, place: FilePlace) {
  const path = normalizeFilePath(place.path);
  if (!path) return null;
  if (place.kind === "home") {
    const details = gatewayRequestUrl(gatewayUrl, "/api/files/stat", { path });
    const content = gatewayRequestUrl(gatewayUrl, "/api/files/blob", { path });
    return details && content ? { details, content: isImagePath(path) ? servedFileUrl(gatewayUrl, path) : content } : null;
  }
  const { kind, projectId, worktreeId } = place;
  const query = { kind, projectId, ...(worktreeId ? { worktreeId } : {}), path };
  const details = gatewayRequestUrl(gatewayUrl, "/api/file-previews/metadata", query);
  const content = gatewayRequestUrl(gatewayUrl, "/api/file-previews/content", query);
  return details && content ? { details, content } : null;
}

/** Null when there is nothing at the path. */
async function fetchDetails(token: RequestToken, url: string, place: FilePlace): Promise<FileDetails | null> {
  const schema = place.kind === "home"
    ? FileStatSchema.transform(({ type, size, modified, mime }) => ({ folder: type === "directory", size, mime, version: modified }))
    : FilePreviewDescriptorSchema.transform(({ sizeBytes, mimeType, version }) => ({ folder: false, size: sizeBytes, mime: mimeType, version }));
  const answer = await fetchAuthenticatedAnswer<FileDetails>({
    url, token, schema, errorMessage: FILES_UNAVAILABLE_ERROR, refusalStatuses: [404],
  });
  return answer.ok ? answer.value : null;
}

/** How a file can be shown, by its name first: the type the computer guesses can be too general. */
function shownAs(name: string, mime: string | undefined): "image" | "markdown" | "text" | "unknown" | "unsupported" {
  if (isImagePath(name)) return "image";
  // An SVG is text, which can be shown.
  if (/\.svg$/i.test(name)) return "text";
  const byName = classifyFilePreview({ name });
  const kind = byName === "unsupported" ? classifyFilePreview({ name, mimeType: mime }) : byName;
  if (kind === "markdown") return "markdown";
  if (kind === "text" || kind === "table" || kind === "html") return "text";
  // Names such as LICENSE say nothing. The content tells.
  return kind === "unsupported" ? "unknown" : "unsupported";
}

function looksBinary(content: string): boolean {
  const sample = content.slice(0, 4_096);
  if (!sample) return false;
  let controlCharacters = 0;
  for (let index = 0; index < sample.length; index += 1) {
    const code = sample.charCodeAt(index);
    if (code === 0) return true;
    if (code < 9 || (code > 13 && code < 32)) controlCharacters += 1;
  }
  return controlCharacters / sample.length > 0.1;
}

/**
 * What the app shows of a file. A file that is missing or cannot be shown is an
 * answer; it rejects, with the status if there was one, when the computer gave none.
 */
export async function fetchFilePreview(
  token: RequestToken,
  gatewayUrl: string,
  place: FilePlace,
): Promise<FilePreview> {
  const urls = addresses(gatewayUrl, place);
  if (!urls) throw new Error(FILES_UNAVAILABLE_ERROR);
  const details = await fetchDetails(token, urls.details, place);
  if (!details) return MISSING;
  if (details.folder) return { kind: "folder" };

  const { size, version } = details;
  const shown = shownAs(fileName(place.path), details.mime);
  if (shown === "image") {
    const bearer = await resolveRequestToken(token, FILES_UNAVAILABLE_ERROR);
    return { kind: "image", uri: urls.content, authorization: `Bearer ${bearer}`, version };
  }
  if (shown === "unsupported" || size === undefined) return { kind: "unavailable", reason: "unsupported", size };
  if (size > MAX_TEXT_BYTES) {
    return { kind: "unavailable", reason: shown === "unknown" ? "unsupported" : "too-large", size };
  }

  return fetchAuthenticatedResponse<FilePreview>(
    { url: urls.content, token, errorMessage: FILES_UNAVAILABLE_ERROR, expectedStatuses: [404] },
    async (response) => {
      if (!response.ok) return MISSING;
      const content = await response.text();
      const received = new TextEncoder().encode(content).byteLength;
      if (received > MAX_TEXT_BYTES) return { kind: "unavailable", reason: "too-large", size: received };
      if (looksBinary(content)) return { kind: "unavailable", reason: "unsupported", size: received };
      return { kind: shown === "markdown" ? "markdown" : "text", content };
    },
  );
}

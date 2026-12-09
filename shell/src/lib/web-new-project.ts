import { z } from "zod/v4";
import { getGatewayUrl } from "./gateway";

// Web Studio's New project (Figma L5.1/L5.2) over the gateway routes Electron uses. The gateway bounds a clone at five
// minutes; waiting slightly longer lets its own timeout error win.
const CLONE_TIMEOUT_MS = 310_000;
const CREATE_TIMEOUT_MS = 30_000;

export type WebNewProjectRequest =
  | { kind: "clone"; url: string; requestId: string }
  | { kind: "scratch"; name: string; requestId: string };

export type WebNewProjectResult =
  | { ok: true; project: { slug: string; id?: string } }
  | { ok: false; message: string };

const CreatedSchema = z.object({
  project: z.object({
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    id: z.string().min(1).max(200).optional(),
  }),
});

const ErrorSchema = z.object({
  error: z.union([z.string().max(64), z.object({ code: z.string().max(64) })]),
});

function failureMessage(kind: WebNewProjectRequest["kind"], code: string | null): string {
  switch (code) {
    case "slug_conflict":
      return "A project with that name already exists. Choose a different name.";
    case "github_auth_required":
      return "GitHub isn't connected on this computer. Sign in from the terminal, then try again.";
    case "github_ssh_setup_required":
      return "Open Settings → Connect Apps → GitHub Developer to finish SSH setup, then try again.";
    case "invalid_repository_url":
      return "That doesn't look like a GitHub repository link.";
    default:
      return kind === "clone" ? "Couldn't clone the repository. Check the link and try again." : "Couldn't create the project. Try again.";
  }
}

async function errorCode(response: Response): Promise<string | null> {
  try {
    const parsed = ErrorSchema.safeParse(await response.json());
    if (!parsed.success) return null;
    return typeof parsed.data.error === "string" ? parsed.data.error : parsed.data.error.code;
  } catch (error: unknown) {
    console.warn("[studio] new project error body unreadable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/** Clones a GitHub repository or creates an empty project on this computer. Messages are app copy, never the server's. */
export async function createWebProject(
  request: WebNewProjectRequest,
  options: { gatewayUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<WebNewProjectResult> {
  const gatewayUrl = options.gatewayUrl ?? getGatewayUrl();
  const fetchImpl = options.fetchImpl ?? fetch;
  const clone = request.kind === "clone";
  const body = clone
    ? { url: request.url, displayName: request.url.split("/").pop() ?? request.url, clientRequestId: request.requestId }
    : { name: request.name, mode: "scratch", clientRequestId: request.requestId };
  let response: Response;
  try {
    response = await fetchImpl(`${gatewayUrl}${clone ? "/api/projects/clone" : "/api/projects"}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(clone ? CLONE_TIMEOUT_MS : CREATE_TIMEOUT_MS),
    });
  } catch (error: unknown) {
    console.warn("[studio] new project request failed", error instanceof Error ? error.name : "UnknownError");
    return { ok: false, message: "Couldn't reach your Matrix computer. Check the connection and try again." };
  }
  if (!response.ok) {
    const code = await errorCode(response);
    console.warn("[studio] new project refused", response.status, code ?? "unknown");
    return { ok: false, message: failureMessage(request.kind, code) };
  }
  let created: z.infer<typeof CreatedSchema>["project"];
  try {
    const parsed = CreatedSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.warn("[studio] new project answer missing a project slug");
      return { ok: false, message: "Couldn't create the project. Try again." };
    }
    created = parsed.data.project;
  } catch (error: unknown) {
    console.warn("[studio] new project answer unreadable", error instanceof Error ? error.name : "UnknownError");
    return { ok: false, message: "Couldn't create the project. Try again." };
  }
  return { ok: true, project: created.id ? { slug: created.slug, id: created.id } : { slug: created.slug } };
}

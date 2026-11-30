import { createContext, useEffect, useState } from "react";
import type { FileResourceRef } from "@matrix-os/contracts";
import { z } from "zod/v4";
import type { RenameableConversation } from "./ChatTitleRename";

export const WebProjectSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  name: z.string().min(1),
  // Display-only; an unknown value drops the label instead of the whole list.
  kind: z.enum(["scratch", "github", "folder"]).optional().catch(undefined),
  github: z.object({ owner: z.string().min(1).max(200), repo: z.string().min(1).max(200) }).optional().catch(undefined),
  // Lets the folder picker recognize a folder that is already connected.
  localPath: z.string().max(4096).optional().catch(undefined),
  description: z.string().max(1_000).optional().catch(undefined),
  pinned: z.boolean().optional().catch(undefined),
});
export const ProjectsResponseSchema = z.object({ projects: z.array(WebProjectSchema) });
export type WebProject = z.infer<typeof WebProjectSchema>;
// `projects: null` records a failed load for that request key.
type ProjectsResult = { key: string; projects: WebProject[] | null };
// The newest successful list for one computer and account, kept visible while that same list reloads.
type LoadedProjects = { identity: string; projects: WebProject[] };
export interface WebProjectsState {
  identity: string;
  projects: WebProject[];
  loading: boolean;
  error: boolean;
  retry(): void;
}

/** The owner's projects on the routed computer; a former computer's or account's list is never shown. */
export function useWebProjects(gatewayUrl: string, scopeKey: string): WebProjectsState {
  // The caller's authority scope already includes the verified owner, session,
  // runtime, and authority epoch. Reading Clerk here would crash self-hosted
  // Chat, which deliberately has no ClerkProvider.
  const identity = `${scopeKey}\n${gatewayUrl}`;
  const [result, setResult] = useState<ProjectsResult | null>(null);
  const [loaded, setLoaded] = useState<LoadedProjects | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = `${identity}\n${attempt}`;

  // The gateway derives ownership from the authenticated request. A result is
  // only shown for the request key that produced it, so a former computer's or
  // account's response never populates a newly selected one.
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- projects belong to the current routed VPS and cannot be resolved at shell build time.
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${gatewayUrl}/api/workspace/projects`, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
    }).then(response => {
      if (!response.ok) throw new Error("ProjectsUnavailable");
      return response.json();
    }).then(body => {
      if (controller.signal.aborted) return;
      const projects = ProjectsResponseSchema.parse(body).projects;
      setResult({ key, projects });
      setLoaded({ identity, projects });
    }).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[web-projects] list unavailable", cause instanceof Error ? cause.name : "UnknownError");
      setResult({ key, projects: null });
    });
    return () => controller.abort();
  }, [gatewayUrl, identity, key]);

  const settled = result?.key === key ? result : null;
  // A refresh after a project change keeps rows (and their open dialogs) mounted until the new list arrives.
  const previous = loaded?.identity === identity ? loaded.projects : null;
  return {
    identity,
    projects: settled?.projects ?? previous ?? [],
    loading: settled === null && previous === null,
    error: settled !== null && settled.projects === null,
    retry: () => setAttempt(value => value + 1),
  };
}

/** Chats in one project, matched by project id or slug as on Electron Desktop. */
export function projectChats<T extends RenameableConversation>(chats: readonly T[], project: WebProject): T[] {
  return chats.filter(chat => {
    const projectId = chat.canonicalRecord?.projectId;
    return projectId !== undefined && (projectId === project.id || projectId === project.slug);
  });
}

/** Existing Gateway file endpoints resolve verified slugs; canonical chats retain immutable IDs. */
export function toGatewayProjectFileResource(resource: FileResourceRef | undefined, project?: Pick<WebProject, "id" | "slug">): FileResourceRef | undefined {
  return resource?.kind === "project" && project && (resource.projectId === project.id || resource.projectId === project.slug)
    ? { ...resource, projectId: project.slug } : resource;
}

/** The routed computer's gateway, provided by the dialog that hosts the add-project folder picker. */
export const WebFolderPickerGateway = createContext<string | null>(null);

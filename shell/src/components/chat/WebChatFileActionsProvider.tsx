"use client";
import { useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { z } from "zod/v4";
import type { FileResourceRef } from "@matrix-os/contracts";
import { filePreviewContentUrl, savePreviewBlob } from "@matrix-os/ui";
import { ShellFileAuthority } from "@/components/file-browser/ShellFileAuthority";
import { useFileBrowser } from "@/hooks/useFileBrowser";
import { readBoundedFileBlob } from "@/lib/read-bounded-file-blob";
import { WebProjectAgentContextNavigation } from "./WebProjectAgentContext";
import { ChatFileActionsContext, webChatFileActions, type WebChatFileActionDeps, type WebChatFileActions } from "./web-chat-file-actions";

const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const FilesLocationSchema = z.object({ path: z.string().min(1).max(4096) });

type Props = {
  gatewayUrl: string;
  project?: { id: string; slug: string };
  resolveMessagePath(rawPath: string): Exclude<FileResourceRef, { kind: "artifact" }> | null;
  openInSidebar(rawPath: string): void;
  children: ReactNode;
};

export function WebChatFileActionsProvider(props: Props) {
  return <ShellFileAuthority>{(identity) => <ScopedProvider {...props} identity={identity} />}</ShellFileAuthority>;
}

function ScopedProvider({ gatewayUrl, project, resolveMessagePath, openInSidebar, identity, children }: Props & { identity: string }) {
  const navigation = useContext(WebProjectAgentContextNavigation);
  // ChatApp passes fresh closures every render; keep the latest without changing the context value.
  const latest = useRef({ resolveMessagePath, openInSidebar });
  useLayoutEffect(() => { latest.current = { resolveMessagePath, openInSidebar }; });
  const value = useMemo<WebChatFileActions>(() => {
    const deps: WebChatFileActionDeps = {
      copy: (text) => navigator.clipboard.writeText(text),
      projectRoot: async (projectId) => {
        if (!project || project.id !== projectId) throw new Error("ProjectFilesUnavailable");
        const response = await fetch(`${gatewayUrl}/api/projects/${encodeURIComponent(project.slug)}/files-location?projectId=${encodeURIComponent(project.id)}`, {
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error("ProjectFilesUnavailable");
        return FilesLocationSchema.parse(await response.json()).path;
      },
      ...(navigation ? { openFilesAt: (homePath: string) => {
        useFileBrowser.getState().requestView("files", { path: homePath, identity });
        navigation.openFiles();
      } } : {}),
      download: async (resource) => {
        const response = await fetch(`${gatewayUrl}${filePreviewContentUrl(resource, { download: true })}`, { signal: AbortSignal.timeout(30_000) });
        savePreviewBlob(await readBoundedFileBlob(response, MAX_DOWNLOAD_BYTES), resource.path.split("/").at(-1) ?? "download");
      },
    };
    return {
      forMessagePath: (rawPath, kind) => {
        const resource = latest.current.resolveMessagePath(rawPath);
        return resource ? webChatFileActions(deps, resource, kind, kind === "file" ? () => latest.current.openInSidebar(rawPath) : undefined) : null;
      },
      forResource: (resource, kind) => webChatFileActions(deps, resource, kind),
    };
  }, [gatewayUrl, project, identity, navigation]);
  return <ChatFileActionsContext.Provider value={value}>{children}</ChatFileActionsContext.Provider>;
}

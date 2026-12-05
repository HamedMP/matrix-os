import type { CanonicalChatDetailResponse, CanonicalChatExecutionRootRef } from "@matrix-os/contracts";
import type { Project } from "../../stores/board";
import type { ConversationPresentationCallbacks } from "../../components/conversation/presentation";
import { useChatFileNavigation } from "../work/ChatFileNavigation";
import { resolveChatInspectorTargetForRun, resolveWorkFilesScope } from "../work/work-files-scope";
import { useFileTargetActions } from "../files/use-file-target-actions";

/** Opening and right-click actions for file paths in Chat messages, resolved against the run that wrote them. */
export function useChatMessageFileCallbacks(
  detail: CanonicalChatDetailResponse | null | undefined,
  projects: readonly Project[],
): Pick<ConversationPresentationCallbacks, "openFile" | "fileActions"> {
  const fileNavigation = useChatFileNavigation();
  const { actionsFor } = useFileTargetActions();
  const resolve = (rawPath: string, executionRoot?: CanonicalChatExecutionRootRef) => {
    if (!fileNavigation || !detail) return null;
    const scope = resolveWorkFilesScope(detail, projects);
    const target = resolveChatInspectorTargetForRun(rawPath, scope, executionRoot, projects);
    return target ? { chatId: scope.chatId, target } : null;
  };
  return {
    openFile: (rawPath, executionRoot) => {
      const resolved = resolve(rawPath, executionRoot);
      if (!resolved || !fileNavigation) return false;
      fileNavigation.open(resolved);
      return true;
    },
    fileActions: (rawPath, kind, executionRoot) => {
      // Folders are usually written with a trailing slash, which path resolution rejects.
      const resolved = resolve(kind === "directory" ? rawPath.replace(/\/+$/, "") : rawPath, executionRoot);
      if (!resolved || !fileNavigation) return null;
      return {
        name: resolved.target.label,
        // The sidebar previews files only.
        ...actionsFor(resolved.target, kind, kind === "file" ? { openInSidebar: () => fileNavigation.open(resolved) } : {}),
      };
    },
  };
}

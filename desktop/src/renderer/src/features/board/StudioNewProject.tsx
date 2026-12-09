import { useState } from "react";
import { displayComputerName, NewProjectDialog, type NewProjectResult } from "@matrix-os/ui/studio";
import { toUserMessage } from "../../lib/errors";
import { useBoard, type Project } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";
import { useTabs } from "../../stores/tabs";
import { parseGitHubHttpsUrl, slugifyProjectName } from "./add-project-model";
import { submitClone, submitNewFolder, type AddProjectSubmitContext } from "./add-project-submit";

/**
 * Electron's Studio New project (Figma L5.1/L5.2) over the same submit path as the Desktop dialog: one
 * clone/create per request id, and a result that settles on another computer or session is never opened here.
 */
export function StudioNewProject({ onClose, onProjectReady }: {
  onClose: () => void;
  onProjectReady?: (project: Project) => Promise<void | (() => void)>;
}) {
  const api = useConnection((s) => s.api);
  const runtimeSlot = useConnection((s) => s.runtimeSlot);
  const authGeneration = useConnection((s) => s.authGeneration);
  const handle = useConnection((s) => s.handle);
  const computer = useRuntimeComputers((s) => s.computers.find((c) => c.runtimeSlot === runtimeSlot));
  const [cloneRequestId] = useState(() => `req_${crypto.randomUUID()}`);
  const [folderRequestId] = useState(() => `req_desktop_folder_${crypto.randomUUID()}`);

  const run = async (action: (ctx: AddProjectSubmitContext) => Promise<void>): Promise<NewProjectResult> => {
    if (!api) return { ok: false, message: "Not connected to your computer. Try again." };
    const sent = { runtimeSlot, authGeneration };
    let finished = false;
    let message: string | null = null;
    const board = useBoard.getState();
    const ctx: AddProjectSubmitContext = {
      api,
      runtimeSlot: runtimeSlot ?? "primary",
      getProjects: () => useBoard.getState().projects,
      createProject: board.createProject,
      selectProject: board.selectProject,
      loadProjects: board.loadProjects,
      openTab: (tab) => useTabs.getState().openTab(tab),
      isCurrent: () => {
        const now = useConnection.getState();
        return now.runtimeSlot === sent.runtimeSlot && now.authGeneration === sent.authGeneration;
      },
      setError: (text) => { message = text; },
      close: () => { finished = true; },
      onProjectReady,
    };
    try {
      await action(ctx);
    } catch (error: unknown) {
      return { ok: false, message: toUserMessage(error) };
    }
    if (finished) return { ok: true };
    return { ok: false, message: message ?? "Your computer changed while this was running. Try again." };
  };

  return (
    <NewProjectDialog
      computer={{ name: computer?.label ? displayComputerName(computer.label) : handle ? "Main computer" : "This computer", kind: computer?.kind === "owned" ? "owned" : "matrix" }}
      onClose={onClose}
      onClone={({ url }) => {
        const parsed = parseGitHubHttpsUrl(url);
        const name = parsed ? slugifyProjectName(parsed.repo) : "";
        if (!parsed || !name) return Promise.resolve({ ok: false, message: "Use a GitHub link like github.com/owner/repo." });
        return run((ctx) => submitClone(ctx, { url: parsed.url, name, displayName: parsed.repo, clientRequestId: cloneRequestId }));
      }}
      onCreate={({ name }) => {
        if (!slugifyProjectName(name)) return Promise.resolve({ ok: false, message: "Use at least one letter or number in the name." });
        return run((ctx) => submitNewFolder(ctx, { name, parentPath: "", clientRequestId: folderRequestId }));
      }}
    />
  );
}

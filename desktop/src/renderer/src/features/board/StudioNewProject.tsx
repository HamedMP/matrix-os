import { toast } from "sonner";
import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import { displayComputerName, NewProjectDialog, useNewProjectRequestIds, type NewProjectComputer, type NewProjectResult, type StudioComputerIconKind } from "@matrix-os/ui/studio";
import type { ApiClient } from "../../lib/api";
import { toUserMessage } from "../../lib/errors";
import { parseProject, useBoard, type Project } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";
import { desktopComputersStore } from "../../stores/studio/computers";
import { useTabs } from "../../stores/tabs";
import { parseGitHubHttpsUrl, slugifyProjectName } from "./add-project-model";
import { submitClone, submitNewFolder, type AddProjectSubmitContext } from "./add-project-submit";
import { cloneProject } from "./clone-project";

const NOT_ON_MATRIX = "New projects go on a Matrix computer for now.";
const OTHER_CREATE_TIMEOUT_MS = 30_000;

/** The computer whose "+" opened New project; This Mac, SSH and node machines show but cannot take one yet. */
export interface StudioNewProjectTarget {
  id: string;
  name: string;
  kind: StudioComputerIconKind;
}

/**
 * Electron's Studio New project (Figma L5.1/L5.2) over the same submit path as the Desktop dialog: one
 * clone/create per request id, and a result that settles on another computer or session is never opened here.
 * Another Matrix computer gets the project through its own runtime client; it is not opened from this one.
 */
export function StudioNewProject({ onClose, onProjectReady, target }: {
  onClose: () => void;
  onProjectReady?: (project: Project) => Promise<void | (() => void)>;
  target?: StudioNewProjectTarget | null;
}) {
  const api = useConnection((s) => s.api);
  const runtimeSlot = useConnection((s) => s.runtimeSlot);
  const authGeneration = useConnection((s) => s.authGeneration);
  const handle = useConnection((s) => s.handle);
  const runtimeComputers = useRuntimeComputers((s) => s.computers);
  const requestId = useNewProjectRequestIds();
  const currentSlot = runtimeSlot ?? "primary";
  const currentId = studioComputerIdForSlot(currentSlot);

  const slotOf = new Map<string, string>();
  const computers: NewProjectComputer[] = runtimeComputers.map((computer) => {
    const id = studioComputerIdForSlot(computer.runtimeSlot);
    slotOf.set(id, computer.runtimeSlot);
    const available = computer.availability === "available";
    return {
      id, name: displayComputerName(computer.label), kind: computer.kind === "owned" ? "owned" : "matrix",
      connection: available ? "connected" : "unavailable",
      ...(available ? {} : { unavailable: "That computer isn't available right now." }),
    };
  });
  if (!slotOf.has(currentId)) {
    slotOf.set(currentId, currentSlot);
    computers.unshift({ id: currentId, name: handle ? "Main computer" : "This computer", kind: "matrix", connection: "connected" });
  }
  if (target && !computers.some((computer) => computer.id === target.id)) {
    computers.push({ id: target.id, name: target.name, kind: target.kind, connection: "connected", unavailable: NOT_ON_MATRIX });
  }

  const run = async (action: (ctx: AddProjectSubmitContext) => Promise<void>): Promise<NewProjectResult> => {
    if (!api) return { ok: false, message: "Not connected to your computer. Try again." };
    const sent = { runtimeSlot, authGeneration };
    let finished = false;
    let message: string | null = null;
    const board = useBoard.getState();
    const ctx: AddProjectSubmitContext = {
      api,
      runtimeSlot: currentSlot,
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

  /** Another Matrix computer: create there, refresh its sidebar group, and say where it went. */
  const runElsewhere = async (
    computerId: string,
    create: (other: ApiClient) => Promise<{ ok: true; slug: string } | { ok: false; message: string }>,
  ): Promise<NewProjectResult> => {
    const slot = slotOf.get(computerId);
    if (!api || !slot) return { ok: false, message: "Not connected to that computer. Try again." };
    const result = await create(api.forRuntime(slot));
    if (!result.ok) return result;
    void desktopComputersStore.refreshComputer(computerId);
    toast.success(`Created ${result.slug} on ${computers.find((computer) => computer.id === computerId)?.name ?? "that computer"}.`);
    return { ok: true };
  };

  return (
    <NewProjectDialog
      computers={computers}
      computerId={target?.id ?? currentId}
      onClose={onClose}
      onClone={({ url, computerId, worktreePerTask }) => {
        const parsed = parseGitHubHttpsUrl(url);
        const name = parsed ? slugifyProjectName(parsed.repo) : "";
        if (!parsed || !name) return Promise.resolve({ ok: false, message: "Use a GitHub link like github.com/owner/repo." });
        if (computerId !== currentId) {
          return runElsewhere(computerId, async (other) => {
            const cloned = await cloneProject({ api: other, url: parsed.url, name, displayName: parsed.repo, worktreePerTask, clientRequestId: requestId("req_", `clone\n${computerId}\n${parsed.url}\n${worktreePerTask}`) });
            return cloned.ok ? { ok: true, slug: cloned.project.slug } : cloned;
          });
        }
        return run((ctx) => submitClone(ctx, { url: parsed.url, name, displayName: parsed.repo, worktreePerTask, clientRequestId: requestId("req_", `clone\n${computerId}\n${parsed.url}\n${worktreePerTask}`) }));
      }}
      onCreate={({ name, computerId, folder, worktreePerTask }) => {
        const slug = slugifyProjectName(name);
        if (!slug) return Promise.resolve({ ok: false, message: "Use at least one letter or number in the name." });
        const key = `create\n${computerId}\n${folder}\n${name}\n${worktreePerTask}`;
        if (computerId !== currentId) {
          return runElsewhere(computerId, async (other) => {
            try {
              let body: { project?: unknown };
              if (folder) {
                // Same as this computer's custom-folder path: make the folder exclusively, then bind it.
                const made = await other.post<{ path?: unknown }>("/api/projects/mkdir", { name: slug, parent: folder, clientRequestId: requestId("req_desktop_folder_", key) }, { timeoutMs: OTHER_CREATE_TIMEOUT_MS });
                if (typeof made.path !== "string" || made.path.length === 0) return { ok: false, message: "Couldn't create the folder. Try again." };
                body = await other.post<{ project?: unknown }>("/api/projects", { name, mode: "folder", path: made.path, worktreePerTask, clientRequestId: requestId("req_desktop_project_", key) }, { timeoutMs: OTHER_CREATE_TIMEOUT_MS });
              } else {
                body = await other.post<{ project?: unknown }>("/api/projects", { name, mode: "scratch", worktreePerTask, clientRequestId: requestId("req_desktop_project_", key) }, { timeoutMs: OTHER_CREATE_TIMEOUT_MS });
              }
              const project = parseProject(body.project);
              return project ? { ok: true, slug: project.slug } : { ok: false, message: "Couldn't create the project. Try again." };
            } catch (error: unknown) {
              console.warn("[add-project] create on another computer failed:", error instanceof Error ? error.name : "UnknownError");
              return { ok: false, message: toUserMessage(error) };
            }
          });
        }
        return run((ctx) => submitNewFolder(ctx, { name, parentPath: folder, worktreePerTask, clientRequestId: requestId("req_desktop_folder_", key) }));
      }}
    />
  );
}

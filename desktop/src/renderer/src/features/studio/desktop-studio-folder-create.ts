import type { InlineCreateMode } from "@matrix-os/ui/studio";
import { useBoard } from "../../stores/board";
import { captureStudioRuntime } from "./studio-terminal-launch";

const PARENT = "projects";
const FOLDER_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const INVALID = "Use lowercase letters, digits and dashes, like pantry-ai.";
const UNAVAILABLE = { ok: false, error: "Couldn't create the folder. Try again." } as const;

export function bindDesktopStudioFolderCreate(computerId: string) {
  const binding = captureStudioRuntime(computerId);
  if (!binding) return null;
  let latest: { name: string; clientRequestId: string } | undefined;
  const mode: InlineCreateMode = {
    id: "folder", label: "Folder", busyLabel: "Creating…",
    prefix: () => `~/${PARENT}/`, placeholder: () => "new-folder",
    validate: (value) => FOLDER_NAME.test(value.trim()) ? null : INVALID,
    async submit(value, place, signal) {
      const name = value.trim();
      if (!FOLDER_NAME.test(name)) return { ok: false, error: INVALID };
      if (place.computerId !== computerId || place.parentFolder !== PARENT || signal.aborted || !binding.current()) return UNAVAILABLE;
      if (latest?.name !== name) latest = { name, clientRequestId: `req_folder_${crypto.randomUUID().replaceAll("-", "")}` };
      const response = await binding.client.post<{ path?: unknown }>("/api/projects/mkdir", { ...latest, parent: PARENT }, { signal });
      if (signal.aborted || !binding.current() || response.path !== `${PARENT}/${name}`) return UNAVAILABLE;
      void useBoard.getState().loadProjects(binding.client);
      return { ok: true, folder: response.path };
    },
  };
  return { computerId, place: { computerId, parentFolder: PARENT }, mode, current: binding.current };
}

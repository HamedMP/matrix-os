import { create } from "zustand";
import { useUi } from "../../stores/ui";
import type { StudioNewProjectTarget } from "./StudioNewProject";

/** The computer whose "+" opened Studio's New project; null means the computer the user is on. */
export const useStudioNewProjectTarget = create<{ target: StudioNewProjectTarget | null }>(() => ({ target: null }));

/** Opens Studio's New project preselected on `target` (a computer row's own New… menu), or on the current computer. */
export function openStudioNewProject(target: StudioNewProjectTarget | null = null): void {
  useStudioNewProjectTarget.setState({ target });
  useUi.getState().setCreateProjectOpen(true);
}

export function closeStudioNewProject(): void {
  useUi.getState().setCreateProjectOpen(false);
  useStudioNewProjectTarget.setState({ target: null });
}

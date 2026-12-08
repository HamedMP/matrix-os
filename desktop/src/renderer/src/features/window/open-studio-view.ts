import { useStudioShell } from "../../stores/studio/studio-shell";

/** Switches the main window to the Studio view (palette "Switch to Studio", the Desktop view menu). */
export function openStudioView(): void {
  useStudioShell.getState().setView("studio");
}

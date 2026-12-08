import { Brain, NotebookPen } from "lucide-react";
import { registerRailItem, registerStudioCommand } from "../studio/registry/registries.js";

export interface BrainStudioActions {
  /** Opens the Brain surface (Web: the `__brain__` window; Electron: the Brain tab). */
  openBrain(): void;
  /** Opens quick capture; omitted until the host has a capture overlay. */
  openCapture?(): void;
}

/** Brain's own flag; the Studio host hides every entry whose flag resolves off (R7). */
export const BRAIN_STUDIO_FLAG = "studio_v2_brain";

/**
 * Mounts Brain into Studio from WS-7's own files: the "brain" rail slot and its ⌘K commands.
 * Returns one function that removes everything it registered. Idempotent per call site.
 */
export function registerBrainStudio(actions: BrainStudioActions): () => void {
  const undo = [
    registerRailItem({ id: "brain", label: "Brain", icon: Brain, flag: BRAIN_STUDIO_FLAG, onSelect: actions.openBrain }),
    registerStudioCommand({
      id: "brain.open", title: "Open Brain", group: "Brain", icon: Brain, flag: BRAIN_STUDIO_FLAG,
      keywords: ["notes", "vault", "second brain", "search"], run: actions.openBrain,
    }),
  ];
  if (actions.openCapture) {
    undo.push(registerStudioCommand({
      id: "brain.capture", title: "Capture to Brain", group: "Brain", icon: NotebookPen, flag: BRAIN_STUDIO_FLAG,
      shortcut: "⌘⇧C", keywords: ["capture", "quick note", "remember"], run: actions.openCapture,
    }));
  }
  return () => { for (const remove of undo.reverse()) remove(); };
}

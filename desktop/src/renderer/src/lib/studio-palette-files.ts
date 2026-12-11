import { useMemo } from "react";
import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import type { StudioPaletteProps } from "@matrix-os/ui/studio";
import { toast } from "sonner";
import { nativeFilesProvider } from "../features/files/Ws9NativeFiles";
import { openFileWithDefaultApp, openWithFailureMessage } from "../features/files/office-open-with";
import { openExactFileInDesktopEditor } from "../features/editor/desktop-editor-store";
import { useConnection } from "../stores/connection";
import { useShortcuts } from "../stores/shortcuts";

export function useDesktopPaletteNewTerminalKey(): string | undefined {
  return useShortcuts((state) => state.snapshot?.effective["tabs.new"]?.[0]);
}

/** Use the signed-in connection's own computer. The same gateway URL can route differently after an auth change. */
export function useDesktopStudioPaletteFiles(targetId: string, label: string): StudioPaletteProps["files"] {
  const api = useConnection((s) => s.api);
  const slot = useConnection((s) => s.runtimeSlot);
  const authGeneration = useConnection((s) => s.authGeneration);
  return useMemo<StudioPaletteProps["files"]>(() => {
    if (!api || !slot || targetId !== studioComputerIdForSlot(slot)) return null;
    const boundApi = api.forRuntime(slot);
    return {
      computer: { id: targetId, name: label, kind: "cloud", status: "online", provider: nativeFilesProvider(boundApi) },
      scopeKey: authGeneration,
      openFile(computerId, path) {
        const isCurrent = () => {
          const current = useConnection.getState();
          return current.api === api && current.runtimeSlot === slot && current.authGeneration === authGeneration;
        };
        if (computerId !== targetId || !isCurrent()) return;
        void openFileWithDefaultApp(path, { api: boundApi, isCurrent }).then((result) => {
          if (!isCurrent() || result.status === "opened" || result.status === "stale") return;
          if (result.status === "failed") toast.error(openWithFailureMessage(result.app, path));
          else if (!openExactFileInDesktopEditor(path)) toast.error("The file could not be opened.");
        }, (error: unknown) => {
          if (!isCurrent()) return;
          console.warn("[studio] palette file could not open", error instanceof Error ? error.name : "unknown_error");
          toast.error("The file could not be opened.");
        });
      },
    };
  }, [api, slot, authGeneration, targetId, label]);
}

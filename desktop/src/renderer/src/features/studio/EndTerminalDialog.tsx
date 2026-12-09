import { useState } from "react";
import { create } from "zustand";
import { Button } from "@matrix-os/ui";
import { StudioDialog, formatShortcut } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { useShellSessions } from "../../stores/shell-sessions";

interface PendingEnd { tabId: string; sessionName: string; title: string }

/**
 * Herdr Cmd+W on a terminal ends that terminal, asking first (spec 2706 "Shortcuts (macOS)"); Cmd+Shift+W only
 * hides it. The request lives in a store so the main-process shortcut path (`runStudioShortcut`) can raise it.
 */
export const useEndTerminalRequest = create<{ pending: PendingEnd | null; request: (pending: PendingEnd) => void; clear: () => void }>()((set) => ({
  pending: null,
  request: (pending) => set({ pending }),
  clear: () => set({ pending: null }),
}));

export function EndTerminalDialog({ onEnded }: { onEnded: (tabId: string) => void }) {
  const pending = useEndTerminalRequest((s) => s.pending);
  const clear = useEndTerminalRequest((s) => s.clear);
  const [ending, setEnding] = useState(false);
  const [failed, setFailed] = useState(false);
  const close = () => { setFailed(false); clear(); };
  const end = async () => {
    const api = useConnection.getState().api;
    if (!pending || !api) return;
    setEnding(true);
    const ok = await useShellSessions.getState().deleteSession(api, pending.sessionName);
    setEnding(false);
    if (!ok) { setFailed(true); return; }
    onEnded(pending.tabId);
    close();
  };
  return (
    <StudioDialog
      open={pending !== null}
      onClose={close}
      title={pending ? `End ${pending.title}?` : "End terminal?"}
      description={failed ? "The terminal could not be ended. Try again." : `Its program stops. ${formatShortcut("Mod+Shift+W")} hides it and keeps it running.`}
      footer={(
        <>
          <Button tone="studio" variant="ghost" size="sm" onClick={close}>Cancel</Button>
          <Button tone="studio" variant="destructive" size="sm" disabled={ending} onClick={() => void end()}>End terminal</Button>
        </>
      )}
    />
  );
}

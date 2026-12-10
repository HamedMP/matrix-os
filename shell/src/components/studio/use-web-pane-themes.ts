"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { writeStudioPaneTheme } from "@/lib/studio-terminal-host";
import type { WebTerminalSession } from "./web-studio-terminals";

interface ThemeDraft {
  incarnation: string;
  themeOverrideId: string | null;
}

const MAX_PENDING_THEMES = 64;

/** Unconfirmed edits overlay snapshots for that pane incarnation until saved or explicitly resolved. */
export function useWebPaneThemes(
  sessions: WebTerminalSession[],
  reload: () => Promise<{ data?: WebTerminalSession[]; isError: boolean }>,
) {
  const active = useRef(new Map<string, ThemeDraft>());
  const [drafts, setDrafts] = useState<ReadonlyMap<string, ThemeDraft>>(active.current);

  useEffect(() => {
    const pending = active.current;
    return () => { pending.clear(); };
  }, []);

  const savePaneTheme = useCallback(async (ref: string, incarnation: string, baseRevision: number, themeOverrideId: string | null): Promise<void> => {
    const pending = active.current;
    if (!pending.has(ref) && pending.size >= MAX_PENDING_THEMES) {
      toast.error("Couldn't save the pane theme. Try again.");
      return;
    }
    const draft: ThemeDraft = { incarnation, themeOverrideId };
    pending.set(ref, draft);
    setDrafts(new Map(pending));
    const current = () => pending.get(ref) === draft;
    const clear = () => {
      if (!current()) return;
      pending.delete(ref);
      setDrafts(new Map(pending));
    };

    const result = await writeStudioPaneTheme(ref, { expectedIncarnation: incarnation, baseRevision, themeOverrideId });
    if (!current()) return;
    const refreshed = await reload();
    if (!current()) return;
    const latest = refreshed.data?.find((session) => session.name === ref && session.incarnation === incarnation);
    if (!refreshed.isError && !latest) {
      clear();
      return;
    }
    if (result === "saved" && !refreshed.isError) {
      clear();
      return;
    }
    if (result === "conflict" && !refreshed.isError && latest?.revision !== undefined) {
      const revision = latest.revision;
      toast("Changed on another device", {
        action: { label: "Keep mine", onClick: () => { if (current()) void savePaneTheme(ref, incarnation, revision, themeOverrideId); } },
        cancel: { label: "Use theirs", onClick: clear },
      });
      return;
    }
    toast.error("Couldn't save the pane theme. Try again.", {
      action: { label: "Retry", onClick: () => { if (current()) void savePaneTheme(ref, incarnation, latest?.revision ?? baseRevision, themeOverrideId); } },
    });
  }, [reload]);

  const presented = useMemo(() => drafts.size === 0 ? sessions : sessions.map((session) => {
    const draft = drafts.get(session.name);
    return draft && draft.incarnation === session.incarnation
      ? { ...session, themeOverrideId: draft.themeOverrideId ?? undefined }
      : session;
  }), [drafts, sessions]);
  return { sessions: presented, savePaneTheme };
}

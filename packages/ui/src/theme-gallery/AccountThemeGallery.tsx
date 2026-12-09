"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { clientErrorMessage, isMatrixClientError, type MatrixClient } from "@matrix-os/client";
import type { ThemeActive, ThemeList } from "@matrix-os/contracts/theme-file";
import { ThemeGallery, type ThemeGalleryProps } from "./ThemeGallery.js";
import { themeEventRefresh } from "./theme-event-refresh.js";

export interface ThemeGalleryBinding {
  client: MatrixClient;
  writer(): MatrixClient["themes"];
  isCurrent(): boolean;
  repaint?(): void;
}

function message(error: unknown) {
  return clientErrorMessage(isMatrixClientError(error) ? error.code : "unknown");
}

function useStudioThemes(binding: ThemeGalleryBinding | null) {
  const [snapshot, setSnapshot] = useState<{ binding: ThemeGalleryBinding; list: ThemeList } | null>(null);
  const [active, setActive] = useState<ThemeActive | null>(null);
  const [failure, setFailure] = useState<{ binding: ThemeGalleryBinding; text: string } | null>(null);
  const [pending, setPending] = useState(false);
  const committed = useRef<ThemeActive | null>(null);
  const writing = useRef(false);
  const generation = useRef(0);
  const accept = useCallback((theme: ThemeActive) => {
    if (committed.current && committed.current.revision > theme.revision) return;
    committed.current = theme;
    setActive(theme);
  }, []);

  useEffect(() => {
    if (!binding) return;
    let read = 0;
    let mounted = true;
    setPending(false);
    const load = async () => {
      const request = ++read;
      const { themes } = binding.client;
      try {
        const [list, current] = await Promise.all([themes.list({}), themes.active()]);
        if (!mounted || request !== read) return;
        accept(current);
        setSnapshot({ binding, list });
        setFailure(null);
      } catch (error) {
        if (!mounted || request !== read) return;
        setSnapshot(null);
        setFailure({ binding, text: message(error) });
        throw error;
      }
    };
    const refresh = themeEventRefresh(load);
    refresh.reload();
    const subscription = binding.client.subscribe("themes.events", {
      // Themes reload whole on resync; there is no cursor to resume from.
      onEvent: refresh.reload, onLive: refresh.reload, resync: async () => { await load(); return undefined; },
    });
    return () => {
      mounted = false;
      generation.current++;
      committed.current = null;
      writing.current = false;
      refresh.cancel();
      subscription.close();
    };
  }, [binding, accept]);

  const apply: ThemeGalleryProps["onApply"] = async (patch) => {
    if (!active || !binding || writing.current || !binding.isCurrent()) return;
    const origin = generation.current;
    const current = () => generation.current === origin && binding.isCurrent();
    writing.current = true;
    setPending(true);
    setFailure(null);
    setActive({ ...active, ...patch, fellBack: patch.themeId ? false : active.fellBack });
    try {
      const writer = binding.writer();
      const write = (baseRevision: number) => writer.apply({ ...patch, baseRevision });
      const next = await write(active.revision).catch(async (error: unknown) => {
        if (!current() || !isMatrixClientError(error) || error.code !== "conflict") throw error;
        const latest = await writer.active();
        return current() ? write(latest.revision) : undefined;
      });
      if (next && current()) {
        accept(next);
        binding.repaint?.();
      }
    } catch (error) {
      if (current()) {
        setActive(committed.current ?? active);
        setFailure({ binding, text: message(error) });
      }
    } finally {
      if (generation.current === origin) {
        writing.current = false;
        setPending(false);
      }
    }
  };
  const list = snapshot && snapshot.binding === binding ? snapshot.list : null;
  const error = failure && failure.binding === binding ? failure.text : null;
  return { list, active, apply, pending, error };
}

export function AccountThemeGallery({ binding, children, onOpenFolder }: {
  binding: ThemeGalleryBinding | null;
  children?: (hideLocalPickers: boolean) => ReactNode;
  onOpenFolder?: () => void;
}) {
  const { list, active, apply, pending, error } = useStudioThemes(binding);
  const loading = Boolean(binding && !list && !error);
  return <>
    {loading && <div role="status" aria-label="Loading appearance" aria-busy="true" className="space-y-4">
      <div aria-hidden className="grid grid-cols-3 gap-3">{[0, 1, 2].map(i => <div key={i} className="h-[120px] rounded-lg bg-muted" />)}</div>
      <div aria-hidden className="grid grid-cols-4 gap-[10px]">{[0, 1, 2, 3].map(i => <div key={i} className="h-20 rounded-lg bg-muted" />)}</div>
    </div>}
    {list && active && <fieldset style={{ display: "contents" }} disabled={pending} aria-busy={pending}>
      <ThemeGallery themes={list} active={active} onApply={apply} onOpenFolder={onOpenFolder} />
    </fieldset>}
    {error && <p role="alert" className="text-[12px]" style={{ color: "var(--danger-text, var(--destructive-text))" }}>{error}</p>}
    {children?.(loading || Boolean(list && active))}
  </>;
}

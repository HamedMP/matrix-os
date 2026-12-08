"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import type { ThemeActive, ThemeList } from "@matrix-os/contracts/theme-file";
import { ThemeGallery } from "@matrix-os/ui/theme-gallery";
import { getShellMatrixClient, useStudioFlag } from "@/lib/matrix-client";

type Patch = { themeId?: string; mode?: ThemeActive["mode"]; accent?: string | null };

/**
 * Appearance → Mode, Themes, Custom themes, Accent (3g.13, spec 2773 T5) on Web,
 * behind `studio_v2_api`. Applies optimistically; a conflict re-reads the
 * revision and re-applies the user's choice, which is their latest action.
 */
export function StudioThemesBlock({ onOpenFolder, children }: { onOpenFolder?: () => void; children?: (galleryReady: boolean) => ReactNode }) {
  const enabled = useStudioFlag("studio_v2_api");
  const [themes, setThemes] = useState<ThemeList | null>(null);
  const [active, setActive] = useState<ThemeActive | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadGeneration = useRef(0);

  const load = useCallback((): Promise<void> => {
    const generation = ++loadGeneration.current;
    const client = getShellMatrixClient();
    return Promise.all([client.themes.list({}), client.themes.active()]).then(
      ([list, current]) => {
        if (generation !== loadGeneration.current) return;
        setThemes(list);
        setActive(current);
        setError(null);
      },
      (err: unknown) => {
        if (generation !== loadGeneration.current) return;
        console.warn("[themes] load failed", isMatrixClientError(err) ? err.code : "unknown");
        setThemes(null);
        setError(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown"));
      },
    );
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void load();
    // A dropped theme file or a change from another device shows without a reload (T4).
    const subscription = getShellMatrixClient().subscribe("themes.events", {
      onEvent: () => { void load(); },
      resync: () => load().then(() => undefined),
      // The first load ran before the stream existed: re-read once its head is known so nothing in between is missed.
      onLive: () => { void load(); },
    });
    return () => {
      loadGeneration.current++;
      subscription.close();
    };
  }, [enabled, load]);

  const apply = useCallback((patch: Patch) => {
    if (!active) return;
    const previous = active;
    setActive({ ...active, ...(patch.themeId ? { themeId: patch.themeId, fellBack: false } : {}), ...(patch.mode ? { mode: patch.mode } : {}), ...(patch.accent !== undefined ? { accent: patch.accent } : {}) });
    setError(null);
    const client = getShellMatrixClient();
    const attempt = (baseRevision: number): Promise<ThemeActive> => client.themes.apply({ baseRevision, ...patch });
    attempt(previous.revision)
      .catch((err: unknown) => isMatrixClientError(err) && err.code === "conflict"
        ? client.themes.active().then((latest) => attempt(latest.revision))
        : Promise.reject(err))
      .then(
        (next) => setActive(next),
        (err: unknown) => {
          setActive(previous);
          setError(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown"));
        },
      );
  }, [active]);

  const galleryReady = Boolean(enabled && themes && active);
  return <>
    {galleryReady && <ThemeGallery themes={themes} active={active} onApply={apply} {...(onOpenFolder ? { onOpenFolder } : {})} />}
    {enabled && error && <p role="alert" className="text-[12px] text-destructive">{error}</p>}
    {children?.(galleryReady)}
  </>;
}

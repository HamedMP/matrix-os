import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import type { ThemeActive, ThemeList } from "@matrix-os/contracts/theme-file";
import { ThemeGallery } from "@matrix-os/ui/theme-gallery";
import { useConnection } from "../../../stores/connection";
import { useAppearance } from "../../../stores/appearance";
import { matrixClientFor, useDesktopStudioFlag } from "../../../lib/matrix-client";

type Patch = { themeId?: string; mode?: ThemeActive["mode"]; accent?: string | null };

/**
 * Appearance → Mode, Themes, Custom themes, Accent on Electron Desktop (3g.13, spec 2773 T5),
 * the same component as Web. Built-in themes and mode also go to the local appearance store so
 * this window repaints; file themes and the accent paint once WS-15's appearance store reads `themes.active`.
 */
export default function StudioThemesBlock({ children }: { children?: (galleryReady: boolean) => ReactNode }) {
  const enabled = useDesktopStudioFlag("studio_v2_api");
  const api = useConnection((state) => state.api);
  const setThemeId = useAppearance((state) => state.setThemeId);
  const setMode = useAppearance((state) => state.setMode);
  const [catalog, setCatalog] = useState<{ api: typeof api; themes: ThemeList } | null>(null);
  const [active, setActive] = useState<ThemeActive | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadGeneration = useRef(0);

  const load = useCallback((): Promise<void> => {
    if (!api) return Promise.resolve();
    const generation = ++loadGeneration.current;
    const client = matrixClientFor(api);
    return Promise.all([client.themes.list({}), client.themes.active()]).then(
      ([list, current]) => {
        if (generation !== loadGeneration.current) return;
        setCatalog({ api, themes: list });
        setActive(current);
        setError(null);
      },
      (err: unknown) => {
        if (generation !== loadGeneration.current) return;
        setCatalog(null);
        setError(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown"));
      },
    );
  }, [api]);

  useEffect(() => {
    if (!enabled || !api) return;
    void load();
    const subscription = matrixClientFor(api).subscribe("themes.events", {
      onEvent: () => { void load(); },
      resync: () => load().then(() => undefined),
      // The first load ran before the stream existed: re-read once its head is known so nothing in between is missed.
      onLive: () => { void load(); },
    });
    return () => {
      loadGeneration.current++;
      subscription.close();
    };
  }, [enabled, api, load]);

  const apply = useCallback((patch: Patch) => {
    if (!api || !active) return;
    const previous = active;
    setActive({ ...active, ...(patch.themeId ? { themeId: patch.themeId, fellBack: false } : {}), ...(patch.mode ? { mode: patch.mode } : {}), ...(patch.accent !== undefined ? { accent: patch.accent } : {}) });
    setError(null);
    const client = matrixClientFor(api);
    const attempt = (baseRevision: number) => client.themes.apply({ baseRevision, ...patch });
    attempt(previous.revision)
      .catch((err: unknown) => isMatrixClientError(err) && err.code === "conflict"
        ? client.themes.active().then((latest) => attempt(latest.revision))
        : Promise.reject(err))
      .then(
        (next) => {
          setActive(next);
          if (patch.themeId && !patch.themeId.includes(":")) void setThemeId(patch.themeId);
          if (patch.mode) void setMode(patch.mode);
        },
        (err: unknown) => {
          setActive(previous);
          setError(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown"));
        },
      );
  }, [api, active, setThemeId, setMode]);

  const themes = catalog && catalog.api === api ? catalog.themes : null;
  const galleryReady = Boolean(enabled && themes && active);
  return <>
    {galleryReady && <ThemeGallery themes={themes} active={active} onApply={apply} />}
    {enabled && error && <p role="alert" className="text-[12px]" style={{ color: "#dc2626" }}>{error}</p>}
    {children?.(galleryReady)}
  </>;
}

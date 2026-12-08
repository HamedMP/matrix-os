import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import type { ThemeActive, ThemeList } from "@matrix-os/contracts/theme-file";
import { ThemeGallery } from "@matrix-os/ui/theme-gallery";
import { useConnection } from "../../../stores/connection";
import { useAppearance } from "../../../stores/appearance";
import { accountThemeWriter } from "../../../stores/appearance-account-sync";
import { themeEventRefresh } from "../../../stores/theme-event-refresh";
import { matrixClientFor, useDesktopStudioFlag } from "../../../lib/matrix-client";

type Patch = { themeId?: string; mode?: ThemeActive["mode"]; accent?: string | null };

/**
 * Appearance → Mode, Themes, Custom themes, Accent on Electron Desktop (3g.13, spec 2773 T5),
 * the same component as Web. The window paints the committed account snapshot.
 */
export default function StudioThemesBlock({ children }: { children?: (galleryReady: boolean) => ReactNode }) {
  const studio = useDesktopStudioFlag("studio_v2");
  const themeApi = useDesktopStudioFlag("studio_v2_api");
  const enabled = studio && themeApi;
  const api = useConnection((state) => state.api);
  const refreshServerTheme = useAppearance((state) => state.refreshServerTheme);
  const [catalog, setCatalog] = useState<{ api: typeof api; themes: ThemeList } | null>(null);
  const [active, setActive] = useState<ThemeActive | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadGeneration = useRef(0);
  const binding = useRef(0);
  const committed = useRef<ThemeActive | null>(null);
  const writing = useRef(false);
  const [pending, setPending] = useState(false);
  const showCommitted = useCallback((theme: ThemeActive) => {
    if (committed.current && committed.current.revision > theme.revision) return;
    committed.current = theme;
    setActive(theme);
  }, []);

  const load = useCallback((): Promise<void> => {
    if (!api) return Promise.resolve();
    const generation = ++loadGeneration.current;
    const client = matrixClientFor(api);
    return Promise.all([client.themes.list({}), client.themes.active()]).then(
      ([list, current]) => {
        if (generation !== loadGeneration.current) return;
        setCatalog({ api, themes: list });
        showCommitted(current);
        setError(null);
      },
      (err: unknown) => {
        if (generation !== loadGeneration.current) return;
        setCatalog(null);
        setError(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown"));
        throw err;
      },
    );
  }, [api, showCommitted]);

  useEffect(() => {
    if (!enabled || !api) return;
    const { reload, cancel } = themeEventRefresh(load);
    setPending(false);
    reload();
    const subscription = matrixClientFor(api).subscribe("themes.events", {
      onEvent: reload,
      resync: () => load().then(() => undefined),
      // The first load ran before the stream existed: re-read once its head is known so nothing in between is missed.
      onLive: reload,
    });
    return () => {
      loadGeneration.current++;
      binding.current++;
      committed.current = null;
      writing.current = false;
      cancel();
      subscription.close();
    };
  }, [enabled, api, load]);

  const apply = useCallback((patch: Patch) => {
    if (!api || !active || writing.current) return;
    writing.current = true;
    setPending(true);
    const previous = active;
    setActive({ ...active, ...(patch.themeId ? { themeId: patch.themeId, fellBack: false } : {}), ...(patch.mode ? { mode: patch.mode } : {}), ...(patch.accent !== undefined ? { accent: patch.accent } : {}) });
    setError(null);
    const client = matrixClientFor(api);
    const origin = binding.current;
    const writer = accountThemeWriter(api);
    const isCurrent = () => origin === binding.current && useConnection.getState().api === api
      && client.flags.get("studio_v2") && client.flags.get("studio_v2_api");
    const attempt = async (baseRevision: number) => {
      if (isCurrent()) return writer.apply({ baseRevision, ...patch });
    };
    attempt(previous.revision)
      .catch((err: unknown) => isCurrent() && isMatrixClientError(err) && err.code === "conflict"
        ? writer.active().then((latest) => attempt(latest.revision))
        : Promise.reject(err))
      .then(
        (next) => {
          if (!next || !isCurrent()) return;
          showCommitted(next);
          void refreshServerTheme();
        },
        (err: unknown) => {
          if (!isCurrent()) return;
          setActive(committed.current ?? previous);
          setError(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown"));
        },
      ).finally(() => {
        if (binding.current !== origin) return;
        writing.current = false;
        setPending(false);
      });
  }, [api, active, refreshServerTheme, showCommitted]);

  const themes = catalog && catalog.api === api ? catalog.themes : null;
  const galleryReady = Boolean(enabled && themes && active);
  return <>
    {galleryReady && <fieldset style={{ display: "contents" }} disabled={pending} aria-busy={pending}>
      <ThemeGallery themes={themes} active={active} onApply={apply} />
    </fieldset>}
    {enabled && error && <p role="alert" className="text-[12px]" style={{ color: "#dc2626" }}>{error}</p>}
    {children?.(galleryReady)}
  </>;
}

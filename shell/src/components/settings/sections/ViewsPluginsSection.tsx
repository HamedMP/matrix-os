"use client";

import { useCallback, useEffect, useState } from "react";
import { clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import type { ViewList } from "@matrix-os/contracts/view-registry";
import { InstallViewFromGit, InstalledViews } from "@matrix-os/ui/views-plugins";
import { getShellMatrixClient } from "@/lib/matrix-client";

/** A Git check can take up to the server's 55 s preview deadline. */
const PREVIEW_TIMEOUT_MS = 58_000;
const fail = (err: unknown): Promise<never> => Promise.reject(new Error(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown")));

/** Settings → Views & plugins (frame 21.2, spec 2773 V3), behind `studio_v2_api`. */
export function ViewsPluginsSection() {
  const [views, setViews] = useState<ViewList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  /** `isActive` stops a reply that arrives after unmount from setting state. */
  const load = useCallback((isActive: () => boolean = () => true): Promise<void> => {
    setLoading(true);
    return getShellMatrixClient().views.list().then(
      (list) => { if (!isActive()) return; setViews(list); setError(false); setLoading(false); },
      (err: unknown) => {
        console.warn("[views-plugins] list failed", isMatrixClientError(err) ? err.code : "unknown");
        if (!isActive()) return;
        setError(true);
        setLoading(false);
      },
    );
  }, []);

  useEffect(() => {
    let active = true;
    void load(() => active);
    return () => { active = false; };
  }, [load]);

  const onToggle = useCallback((view: string, enabled: boolean): Promise<void> => {
    const client = getShellMatrixClient();
    const change = enabled ? client.views.enable({ view }) : client.views.disable({ view });
    return change.then(
      () => load(),
      (err: unknown) => Promise.reject(new Error(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown"))),
    );
  }, [load]);

  const onPreview = useCallback((git: string) => getShellMatrixClient().views.install.preview({ source: { git } }, { timeoutMs: PREVIEW_TIMEOUT_MS }).catch(fail), []);
  const onUninstall = useCallback((view: string) => {
    const client = getShellMatrixClient();
    return client.views.uninstall({ view }).then(
      (result) => { void load(); return { undo: () => client.views.restore({ token: result.undo.token }).then(() => load(), fail) }; },
      fail,
    );
  }, [load]);
  const onInstall = useCallback((previewId: string, scopes: string[]) => getShellMatrixClient().views.install.commit({ previewId, scopes }).catch(fail), []);

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 p-6">
      <p className="text-[13px] text-muted-foreground">Views, skins and themes built on the public Matrix API.</p>
      <h2 className="text-[15px] font-semibold">Installed views</h2>
      <InstalledViews views={views} loading={loading} error={error} onToggle={onToggle} onRetry={() => void load()} onUninstall={onUninstall} />
      <h2 className="text-[15px] font-semibold">Install from Git URL</h2>
      <InstallViewFromGit onPreview={onPreview} onInstall={onInstall} onInstalled={() => { void load(); }} />
    </div>
  );
}

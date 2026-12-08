import { useCallback, useEffect, useState } from "react";
import { clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import type { ViewList } from "@matrix-os/contracts/view-registry";
import { InstallViewFromGit, InstalledViews } from "@matrix-os/ui/views-plugins";
import { useConnection } from "../../../stores/connection";
import { matrixClientFor } from "../../../lib/matrix-client";

/** A Git check can take up to the server's 55 s preview deadline. */
const PREVIEW_TIMEOUT_MS = 58_000;
const fail = (err: unknown): Promise<never> => Promise.reject(new Error(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown")));

/** Settings → Views & plugins (frame 21.2, spec 2773 V3): the same component as Web, on the Electron transport. */
export default function ViewsPluginsSection() {
  const api = useConnection((state) => state.api);
  const [views, setViews] = useState<ViewList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  /** `isActive` stops a reply that arrives after unmount from setting state. */
  const load = useCallback((isActive: () => boolean = () => true): Promise<void> => {
    if (!api) return Promise.resolve();
    setLoading(true);
    return matrixClientFor(api).views.list().then(
      (list) => { if (!isActive()) return; setViews(list); setError(false); setLoading(false); },
      (err: unknown) => {
        console.warn("[views-plugins] list failed", isMatrixClientError(err) ? err.code : "unknown");
        if (!isActive()) return;
        setError(true);
        setLoading(false);
      },
    );
  }, [api]);

  useEffect(() => {
    let active = true;
    void load(() => active);
    return () => { active = false; };
  }, [load]);

  const onToggle = useCallback((view: string, enabled: boolean): Promise<void> => {
    if (!api) return Promise.reject(new Error(clientErrorMessage("offline")));
    const client = matrixClientFor(api);
    const change = enabled ? client.views.enable({ view }) : client.views.disable({ view });
    return change.then(
      () => load(),
      (err: unknown) => Promise.reject(new Error(clientErrorMessage(isMatrixClientError(err) ? err.code : "unknown"))),
    );
  }, [api, load]);

  const onPreview = useCallback((git: string) => api ? matrixClientFor(api).views.install.preview({ source: { git } }, { timeoutMs: PREVIEW_TIMEOUT_MS }).catch(fail) : Promise.reject(new Error(clientErrorMessage("offline"))), [api]);
  const onUninstall = useCallback((view: string) => {
    if (!api) return Promise.reject(new Error(clientErrorMessage("offline")));
    const client = matrixClientFor(api);
    return client.views.uninstall({ view }).then(
      (result) => { void load(); return { undo: () => client.views.restore({ token: result.undo.token }).then(() => load(), fail) }; },
      fail,
    );
  }, [api, load]);
  const onInstall = useCallback((previewId: string, scopes: string[]) => api ? matrixClientFor(api).views.install.commit({ previewId, scopes }).catch(fail) : Promise.reject(new Error(clientErrorMessage("offline"))), [api]);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px] opacity-70">Views, skins and themes built on the public Matrix API.</p>
      <h2 className="text-[15px] font-semibold">Installed views</h2>
      <InstalledViews views={views} loading={loading} error={error} onToggle={onToggle} onRetry={() => void load()} onUninstall={onUninstall} />
      <h2 className="text-[15px] font-semibold">Install from Git URL</h2>
      <InstallViewFromGit onPreview={onPreview} onInstall={onInstall} onInstalled={() => { void load(); }} />
    </div>
  );
}

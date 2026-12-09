import { useMemo } from "react";
import type { SurfaceProps } from "@/platform/feature";

const APPS = new Set(["docs", "sheets", "calendar", "mail"]);

/**
 * A gateway-served app (Docs, Sheets, Calendar, Mail) embedded in a Studio tab, as Figma H.1/H.2
 * open it: the whole tab body is the app. Sandboxed with an opaque origin like every Matrix app.
 * The file to open rides in the query (`?path=`, `?template=`).
 */
export function AppFrame({ tab }: SurfaceProps) {
  const app = typeof tab.params.app === "string" && APPS.has(tab.params.app) ? tab.params.app : "docs";
  const src = useMemo(() => {
    const query = new URLSearchParams();
    if (typeof tab.params.path === "string") query.set("path", tab.params.path);
    if (typeof tab.params.template === "string") query.set("template", tab.params.template);
    const text = query.toString();
    return `/apps/${app}/${text ? `?${text}` : ""}`;
  }, [app, tab.params.path, tab.params.template]);
  return (
    <iframe
      title={tab.title}
      src={src}
      sandbox="allow-scripts allow-forms allow-downloads allow-modals"
      className="min-h-0 w-full flex-1 border-0 bg-surface-base"
    />
  );
}

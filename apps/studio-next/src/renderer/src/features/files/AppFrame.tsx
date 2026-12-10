import { FileText, FolderOpen, Sparkles } from "lucide-react";
import { useMemo } from "react";
import { Button, EmptyState, InfoTip } from "@matrix-os/studio-ui";
import type { SurfaceProps } from "@/platform/feature";
import { useAppFrame, WebView } from "@/platform/web-view";
import { parentPath } from "./model";
import { openChatAbout, openChatDraft, openFilesTab } from "./open";

const APPS = new Set(["docs", "sheets", "calendar", "mail"]);
const NAMES: Record<string, string> = { docs: "Docs", sheets: "Sheets", calendar: "Calendar", mail: "Mail" };

/**
 * A gateway-served app (Docs, Sheets, Calendar, Mail) in a Studio tab, as Figma H.1/H.2 open it.
 *
 * The apps read and write through the `window.MatrixOS` bridge. In the desktop app they run in a
 * `<webview>` whose origin Electron main answers (`host.apps.frame`, main/apps/host.ts), so they
 * open with their data. The web page (captures) has no bridge host: it says so and offers the
 * working paths (Files, an agent). Dev builds can load the raw frame with `?embed=raw`.
 */
export function AppFrame({ tab }: SurfaceProps) {
  const app = typeof tab.params.app === "string" && APPS.has(tab.params.app) ? tab.params.app : "docs";
  const path = typeof tab.params.path === "string" ? tab.params.path : null;
  const slot = tab.computer ?? "primary";
  const src = useMemo(() => {
    const query = new URLSearchParams();
    if (path) query.set("path", path);
    if (typeof tab.params.template === "string") query.set("template", tab.params.template);
    const text = query.toString();
    return `/apps/${app}/${text ? `?${text}` : ""}`;
  }, [app, path, tab.params.template]);

  const query = useMemo(() => ({
    ...(path ? { path } : {}),
    ...(typeof tab.params.template === "string" ? { template: tab.params.template } : {}),
  }), [path, tab.params.template]);
  const frame = useAppFrame(app, slot, query);
  // Desktop app: the app runs with its bridge (files, data, Office home) answered by Electron main.
  if (frame) return <WebView partition={frame.partition} src={frame.src} title={tab.title} className="min-h-0 w-full flex-1 bg-surface-base" />;

  if (import.meta.env.DEV && new URLSearchParams(location.search).get("embed") === "raw") {
    return <iframe title={tab.title} src={src} sandbox="allow-scripts allow-forms allow-downloads allow-modals" className="min-h-0 w-full flex-1 border-0 bg-surface-base" />;
  }
  const name = NAMES[app] ?? "This app";
  return (
    <EmptyState
      className="m-auto"
      icon={FileText}
      title={`${name} opens in the desktop app`}
      description={(
        <span className="inline-flex items-center gap-1">
          Use Files or an agent here.
          <InfoTip label="Why">{`${name} runs as a Matrix app with its own data bridge, which the Studio desktop app hosts. This web page has none.`}</InfoTip>
        </span>
      )}
      actions={(
        <>
          {path ? <Button size="sm" variant="outline" icon={FolderOpen} onClick={() => openFilesTab(slot, `folder:${parentPath(path)}`)}>Show in Files</Button> : null}
          <Button size="sm" variant="ghost" icon={Sparkles} onClick={() => (path ? openChatAbout(slot, path) : openChatDraft(slot, `Help me with ${name}`))}>Ask an agent</Button>
        </>
      )}
    />
  );
}

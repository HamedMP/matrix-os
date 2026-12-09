import { FileText, FolderOpen, Sparkles } from "lucide-react";
import { useMemo } from "react";
import { Button, EmptyState, InfoTip } from "@matrix-os/studio-ui";
import type { SurfaceProps } from "@/platform/feature";
import { parentPath } from "./model";
import { openChatAbout, openChatDraft, openFilesTab } from "./open";

const APPS = new Set(["docs", "sheets", "calendar", "mail"]);
const NAMES: Record<string, string> = { docs: "Docs", sheets: "Sheets", calendar: "Calendar", mail: "Mail" };

/**
 * A gateway-served app (Docs, Sheets, Calendar, Mail) in a Studio tab, as Figma H.1/H.2 open it.
 *
 * The apps read and write through the `window.MatrixOS` bridge, which the host injects into a
 * sandboxed frame and answers over postMessage. Studio does not host that bridge yet, so a bare
 * frame renders blank: until it does, the tab says so and offers the working paths (Files, an
 * agent). Dev builds can still load the raw frame with `?embed=raw` to check the app itself.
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

  if (import.meta.env.DEV && new URLSearchParams(location.search).get("embed") === "raw") {
    return <iframe title={tab.title} src={src} sandbox="allow-scripts allow-forms allow-downloads allow-modals" className="min-h-0 w-full flex-1 border-0 bg-surface-base" />;
  }
  const name = NAMES[app] ?? "This app";
  return (
    <EmptyState
      className="m-auto"
      icon={FileText}
      title={path ? `${name} can’t open files in Studio yet` : `${name} isn’t in Studio yet`}
      description={(
        <span className="inline-flex items-center gap-1">
          Use Files or an agent for now.
          <InfoTip label="Why">{`${name} runs as a Matrix app and needs the app bridge (files, data, Office home) that Web Desktop provides. Studio does not host that bridge yet.`}</InfoTip>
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

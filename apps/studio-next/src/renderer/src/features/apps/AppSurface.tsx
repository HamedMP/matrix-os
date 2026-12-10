import { useMemo } from "react";
import type { SurfaceProps } from "@/platform/feature";
import { useAppFrame, WebView } from "@/platform/web-view";
import { ErrorBanner } from "@matrix-os/studio-ui";
import { safeLaunchPath } from "./model";

/**
 * A running app in its tab. Desktop app: a `<webview>` in the app's own origin with the
 * `window.MatrixOS` bridge answered by Electron main (`host.apps.frame`), so Notes, Todo, Mail and
 * other data apps open with their data. Web page: the computer's `/apps/<slug>/` in a sandboxed
 * frame with an opaque origin (games and static apps run; data apps have no bridge there).
 */
export function AppSurface({ tab }: SurfaceProps) {
  const path = safeLaunchPath(typeof tab.params.path === "string" ? tab.params.path : null);
  const { slug, query } = useMemo(() => {
    const url = path ? URL.parse(path, "http://app.invalid") : null;
    return {
      slug: url?.pathname.split("/")[2] ?? "",
      query: url ? Object.fromEntries(url.searchParams) : {},
    };
  }, [path]);
  const frame = useAppFrame(slug, tab.computer, query);
  if (!path) return <div className="p-5"><ErrorBanner message="This app has no address on the computer." /></div>;
  if (frame) return <WebView partition={frame.partition} src={frame.src} title={tab.title} className="min-h-0 w-full flex-1 bg-surface-base" />;
  return (
    <iframe
      title={tab.title}
      src={path}
      sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
      referrerPolicy="no-referrer"
      className="min-h-0 w-full flex-1 border-0 bg-surface-base"
    />
  );
}

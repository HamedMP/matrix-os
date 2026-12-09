import type { SurfaceProps } from "@/platform/feature";
import { ErrorBanner } from "@matrix-os/studio-ui";
import { safeLaunchPath } from "./model";

/**
 * A running app in its tab: the computer's `/apps/<slug>/` in a sandboxed frame with an opaque
 * origin, so the app can't reach Studio's window, storage or bearer. Apps that read data through
 * `window.MatrixOS` need the app bridge (gap logged: studio-next has no bridge host yet).
 */
export function AppSurface({ tab }: SurfaceProps) {
  const path = safeLaunchPath(typeof tab.params.path === "string" ? tab.params.path : null);
  if (!path) return <div className="p-5"><ErrorBanner message="This app has no address on the computer." /></div>;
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

"use client";

import { Button } from "@/components/ui/button";
import { ShellFileAuthority } from "@/components/file-browser/ShellFileAuthority";
import { usePreviewWindow } from "@/hooks/usePreviewWindow";
import { useWindowManager } from "@/hooks/useWindowManager";

/** Opens a file's text in the Preview window, as the file browser does. */
function openAsFile(path: string, authority: string): void {
  usePreviewWindow.getState().openFile(path, { authority, mode: "source", focus: true });
  const { windows, restoreAndFocusWindow, openWindow } = useWindowManager.getState();
  const preview = windows.find((window) => window.path === "__preview-window__");
  if (preview) restoreAndFocusWindow(preview.id);
  else openWindow("Preview", "__preview-window__", 0);
}

/**
 * An .html file the gateway doesn't mark as the owner's own page (a download, or Matrix Store
 * code) never runs in the app frame. Say so, and offer its text instead.
 */
export function AppPageBlocked({ path }: { path: string }) {
  return (
    <div role="status" className="flex h-full w-full flex-col items-center justify-center gap-3 p-8 text-center">
      <p className="text-sm font-medium">This page can&apos;t run as an app.</p>
      <p className="max-w-sm text-xs text-muted-foreground">Only pages you made on this computer run as apps. You can still read this one as a file.</p>
      <ShellFileAuthority>
        {(identity) => <Button variant="outline" size="sm" onClick={() => openAsFile(path, identity)}>Open as file</Button>}
      </ShellFileAuthority>
    </div>
  );
}

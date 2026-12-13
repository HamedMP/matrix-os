import { SharedChatPanel } from "@matrix-os/ui";
import { useState, type ComponentProps } from "react";

/**
 * Electron's host for a recipient's shared Chat. When the authority ends access the
 * panel is unmounted, so its stream, timers and content view go with it, and the
 * host hears about it to retire the tab (fid-shell L2).
 */
export function DesktopSharedChatPanel({ onSharedChatUnavailable, ...props }: Omit<ComponentProps<typeof SharedChatPanel>, "onUnavailable"> & {
  onSharedChatUnavailable?: (scopeId: string) => void;
}) {
  const [unavailableScopeId, setUnavailableScopeId] = useState<string | null>(null);
  if (unavailableScopeId === props.scopeId) {
    return <div role="alert" className="m-auto max-w-lg rounded-2xl border p-8 text-center">
      <h1 className="text-lg font-medium">Shared Chat unavailable</h1>
      <p className="mt-1 text-sm">Your access may have changed. Return to Shared with me and refresh.</p>
    </div>;
  }
  return <SharedChatPanel {...props} onUnavailable={() => {
    setUnavailableScopeId(props.scopeId);
    onSharedChatUnavailable?.(props.scopeId);
  }} />;
}

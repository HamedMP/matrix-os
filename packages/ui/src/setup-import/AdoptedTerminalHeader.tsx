import type { ComponentProps } from "react";
import { AdoptedPaneHeader } from "./StudioReady.js";

/** Supplied by the scoped import attachment. Its callbacks belong to this exact pane. */
export type AdoptedTerminalBinding = ComponentProps<typeof AdoptedPaneHeader> & { sessionId: string };

export function AdoptedTerminalHeader({ sessionId, binding }: {
  sessionId?: string;
  binding?: AdoptedTerminalBinding;
}) {
  if (!binding || !sessionId || binding.sessionId !== sessionId) return null;
  return <AdoptedPaneHeader multiplexer={binding.multiplexer} computerName={binding.computerName} cwd={binding.cwd}
    busy={binding.busy} onMove={binding.onMove} onDetach={binding.onDetach} />;
}

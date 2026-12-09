"use client";

import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Dialog } from "../Dialog.js";
import { useMatrixAgent, useMatrixAgentStore } from "./matrix-agent-store.js";
import { MatrixAgentBody, type MatrixAgentBodyProps } from "./MatrixAgentOverlay.js";
import { RabbitGlyph } from "./RabbitGlyph.js";
import { contextKey } from "./context.js";

/**
 * Web Mobile agent: a bottom sheet that opens at half height over the page, respects
 * the safe-area insets, and closes on the backdrop, the close button or Escape.
 */
export function AgentSheet({ zIndex, ...props }: MatrixAgentBodyProps & { zIndex: number }) {
  const store = useMatrixAgentStore();
  const open = useMatrixAgent((snapshot) => snapshot.open);
  if (typeof document === "undefined") return null;
  const openTab = () => {
    const snapshot = store.getSnapshot();
    const dismissed = new Set(snapshot.dismissedContext);
    if (props.port.openChatTab({ draft: snapshot.draft, context: snapshot.context.filter((ref) => !dismissed.has(contextKey(ref))) })) { store.consumeTurn(); store.close(); }
  };
  return createPortal(
    <Dialog open={open} onClose={store.close} tone="studio" aria-label="Matrix"
      className="matrix-agent-sheet ph-no-capture" data-testid="agent-sheet"
      overlayStyle={{ position: "fixed", inset: "auto 0 0", margin: 0, width: "100%", maxWidth: "none", zIndex }}>
      {open ? <>
        <span aria-hidden="true" className="matrix-agent-sheet-grip" />
        <header className="matrix-agent-header">
          <span className="matrix-agent-title"><RabbitGlyph size={15} /><span>Matrix</span></span>
          <span className="matrix-agent-header-actions">
            <button type="button" className="matrix-agent-pill" onClick={openTab}>Open in Chat</button>
            <button type="button" aria-label="Close Matrix" className="matrix-agent-icon-button" onClick={store.close}><X size={15} aria-hidden="true" /></button>
          </span>
        </header>
        <MatrixAgentBody {...props} />
      </> : null}
    </Dialog>, document.body,
  );
}

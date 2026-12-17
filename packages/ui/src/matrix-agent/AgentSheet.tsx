"use client";

import { useEffect, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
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
  const sheet = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (open) sheet.current?.focus(); }, [open]);
  if (!open || typeof document === "undefined") return null;
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => { if (event.key === "Escape") store.close(); };
  const openTab = () => {
    const snapshot = store.getSnapshot();
    const dismissed = new Set(snapshot.dismissedContext);
    if (props.port.openChatTab({ draft: snapshot.draft, context: snapshot.context.filter((ref) => !dismissed.has(contextKey(ref))) })) { store.consumeTurn(); store.close(); }
  };
  return createPortal(<>
    <div aria-hidden="true" className="matrix-agent-sheet-backdrop" style={{ zIndex }} onClick={() => store.close()} />
    <dialog open ref={sheet} tabIndex={-1} aria-labelledby="matrix-agent-sheet-title" className="matrix-agent-sheet ph-no-capture" data-testid="agent-sheet" style={{ zIndex }} onKeyDown={onKeyDown}>
      <span aria-hidden="true" className="matrix-agent-sheet-grip" />
      <header className="matrix-agent-header">
        <span className="matrix-agent-title"><RabbitGlyph size={15} /><span id="matrix-agent-sheet-title">Matrix</span></span>
        <span className="matrix-agent-header-actions">
          <button type="button" className="matrix-agent-pill" onClick={openTab}>Open in Chat</button>
          <button type="button" aria-label="Close Matrix" className="matrix-agent-icon-button" onClick={() => store.close()}><X size={15} aria-hidden="true" /></button>
        </span>
      </header>
      <MatrixAgentBody {...props} />
    </dialog>
  </>, document.body);
}

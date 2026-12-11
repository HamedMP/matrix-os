import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { BrainOnboardingSummary } from "@matrix-os/contracts/brain";
import { Dialog } from "../Dialog.js";
import { DoneView } from "./DoneView.js";
import "./her.css";

interface CompletionOffer {
  summary: BrainOnboardingSummary;
  close(): void;
  ask(): void;
}

interface CompletionBinding {
  scope: object;
  isCurrent(): boolean;
  showDesktop(): boolean;
  showBrainAsk(): boolean;
  present(offer: CompletionOffer): void;
}

const CompletionContext = createContext<CompletionBinding | null>(null);

export const useHerCompletionHost = () => useContext(CompletionContext);

/** Mount outside the shell's view switch. The key must change with the authenticated runtime. */
export function HerCompletionOverlayHost({ ownerSessionKey, showDesktop, showBrainAsk, children }: {
  ownerSessionKey: string | null;
  showDesktop?: () => boolean;
  showBrainAsk?: () => boolean;
  children: ReactNode;
}) {
  const scope = useMemo(() => ownerSessionKey === null ? null : {}, [ownerSessionKey]);
  const active = useRef<object | null>(null);
  const [presented, setPresented] = useState<{ offer: CompletionOffer; binding: CompletionBinding } | null>(null);
  useLayoutEffect(() => {
    active.current = scope;
    return () => { active.current = null; };
  }, [scope]);
  const binding = useMemo<CompletionBinding | null>(() => {
    if (!scope) return null;
    const isCurrent = () => active.current === scope;
    const mounted: CompletionBinding = {
      scope, isCurrent,
      showDesktop: () => isCurrent() && (showDesktop?.() ?? false),
      showBrainAsk: () => isCurrent() && (showBrainAsk?.() ?? false),
      present(offer) {
        if (isCurrent()) setPresented({ offer, binding: mounted });
      },
    };
    return mounted;
  }, [scope, showDesktop, showBrainAsk]);
  const current = presented?.binding.scope === scope ? presented : null;

  const dismiss = (action: "close" | "start" | "ask") => {
    if (!current?.binding.isCurrent()) return;
    setPresented(null);
    if (action === "start") current.binding.showDesktop();
    if (action === "ask" && !current.binding.showBrainAsk()) current.offer.ask();
    else current.offer.close();
  };

  return (
    <CompletionContext.Provider value={binding}>
      {children}
      {current && (
        <Dialog open tone="studio" aria-label="Brain setup finished" onClose={() => dismiss("close")}
          className="mxb-root--studio her-completion-shell ph-no-capture">
          <div className="her-root her-completion-overlay">
            <DoneView summary={current.offer.summary} onClose={() => dismiss("close")} onAsk={() => dismiss("ask")}
              onStartUsingMatrix={() => dismiss("start")} onSeeSuggestions={() => dismiss("close")} />
          </div>
        </Dialog>
      )}
    </CompletionContext.Provider>
  );
}

"use client";

import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { ChevronLeft } from "lucide-react";
import { StoreView } from "@matrix-os/ui/store";
import { Button } from "@/components/ui/button";
import { createWebStorePort } from "./web-store-port";

export interface WebMobileStoreHostProps {
  /** The selected home computer's gateway (`StudioComputer.baseUrl`). Every Store request goes there. */
  baseUrl: string;
  /** Back to More. */
  onBack(): void;
  /** Open an installed app on the selected computer. */
  onOpenApp(path: string, name: string): void;
  /** R-BR-9 "Build it with Matrix": the host sends the prompt to a new Chat. */
  onBuildWithMatrix(prompt: string): void;
}

function httpBase(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

/**
 * Web Mobile full-screen Store (Figma M9.1-M9.8, spec 2786 D32): the shared StoreView for the
 * selected home computer, with detail, install, My apps and org approvals. WS-17 owns More → Store,
 * the selected computer and app launch; it mounts this host and gates it on studio_v2 + studio_v2_store.
 */
export function WebMobileStoreHost({ baseUrl, onBack, onOpenApp, onBuildWithMatrix }: WebMobileStoreHostProps) {
  // The port lives as long as the computer does; callbacks are read at call time so a re-render
  // of the parent never rebuilds it (which would reload the Store).
  const callbacks = useRef({ onOpenApp, onBuildWithMatrix });
  useLayoutEffect(() => { callbacks.current = { onOpenApp, onBuildWithMatrix }; });
  const openApp = useCallback((path: string, name: string) => callbacks.current.onOpenApp(path, name), []);
  const buildWithMatrix = useCallback((prompt: string) => callbacks.current.onBuildWithMatrix(prompt), []);
  const base = httpBase(baseUrl);
  const port = useMemo(() => base === null ? null : createWebStorePort(openApp, buildWithMatrix, { baseUrl: base }), [base, openApp, buildWithMatrix]);
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background pt-[max(env(safe-area-inset-top),8px)]" data-testid="web-mobile-store">
      <div className="flex items-center px-2">
        <Button type="button" variant="ghost" size="sm" aria-label="Back to More" onClick={onBack} className="min-h-11">
          <ChevronLeft className="size-5" aria-hidden />
          More
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Keyed by computer: switching starts the Store over, dropping the old computer's lists, dialogs and installs. */}
        {port ? <StoreView key={base} port={port} /> : (
          <p role="alert" className="px-4 pt-4 text-sm text-muted-foreground">This computer&apos;s Store isn&apos;t reachable. Go back and pick your computer again.</p>
        )}
      </div>
    </div>
  );
}

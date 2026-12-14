"use client";

import { useEffectEvent, useLayoutEffect, type ReactNode } from "react";
import { LibraryPageSlot, isLibraryPage } from "../pages/LibraryPageSlot";
import type { LibraryRenderState } from "./index";

type ProjectSession = (signal: AbortSignal) => (() => void) | void;
type PageServices = Omit<Parameters<typeof LibraryPageSlot>[0], "state" | "dialogOnly"> & { onProjectSession?: ProjectSession };

function ProjectSessionLease({ open, children }: { open: ProjectSession; children: ReactNode }) {
  const start = useEffectEvent(open);
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    const close = start(lifetime.signal);
    return () => { lifetime.abort(); close?.(); };
  }, []);
  return children;
}

export function libraryPageSlots({ onProjectSession, ...services }: PageServices) {
  return {
    renderPage: (state: LibraryRenderState) => {
      if (!isLibraryPage(state.route)) return null;
      const page = <LibraryPageSlot state={state} {...services} />;
      return state.route.kind === "new-project" && onProjectSession
        ? <ProjectSessionLease open={onProjectSession}>{page}</ProjectSessionLease> : page;
    },
    renderDialogs: (state: LibraryRenderState) => state.dialog && !isLibraryPage(state.route)
      ? <LibraryPageSlot state={state} {...services} dialogOnly /> : null,
  };
}

"use client";

import { ACADEMY_BUILTIN_PATH, registerAcademyStudio, setAcademyGateway } from "@matrix-os/ui/academy";
import { getShellMatrixClient } from "@/lib/matrix-client";
import type { StudioHost } from "@matrix-os/ui/studio";
import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";
import { AcademyWindow, WebAcademySurface } from "./academy-studio";

/** Registers Academy with the Web Studio host (Web Studio presentation). */
export function registerAcademyWebStudio(host: StudioHost): () => void {
  // Settings › Academy may open before the Academy tab; it reads through the same-origin client.
  setAcademyGateway(getShellMatrixClient());
  return registerAcademyStudio(host, WebAcademySurface);
}

// Web Desktop and Web Canvas window (imported by builtin-surface-mounts.ts).
registerBuiltinSurface(ACADEMY_BUILTIN_PATH, AcademyWindow);

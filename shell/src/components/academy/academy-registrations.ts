"use client";

import { ACADEMY_BUILTIN_PATH, registerAcademyStudio } from "@matrix-os/ui/academy";
import type { StudioHost } from "@matrix-os/ui/studio";
import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";
import { AcademyWindow, WebAcademySurface } from "./academy-studio";

/** Registers Academy with the Web Studio host (Web Studio presentation). */
export function registerAcademyWebStudio(host: StudioHost): () => void {
  return registerAcademyStudio(host, WebAcademySurface);
}

// Web Desktop and Web Canvas window (imported by builtin-surface-mounts.ts).
registerBuiltinSurface(ACADEMY_BUILTIN_PATH, AcademyWindow);

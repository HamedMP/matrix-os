"use client";

import { BROWSER_RUNS_BUILTIN_PATH, BROWSER_RUNS_FLAG, BROWSER_RUNS_TITLE, BrowserRunsSurface } from "@matrix-os/ui/browser-runs";
import "@matrix-os/ui/browser-runs.css";
import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";
import { SectionWindow } from "@/components/studio-sections/SectionWindow";

/** The `__browser-runs__` window in Web Desktop and Web Canvas (Figma 84.15). */
export function BrowserRunsWindow() {
  return <SectionWindow flag={BROWSER_RUNS_FLAG} title={BROWSER_RUNS_TITLE}><BrowserRunsSurface /></SectionWindow>;
}

registerBuiltinSurface(BROWSER_RUNS_BUILTIN_PATH, BrowserRunsWindow);

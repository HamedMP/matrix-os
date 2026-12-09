"use client";

import { Lock } from "lucide-react";
import { BROWSER_RUNS_BUILTIN_PATH, BROWSER_RUNS_FLAG, BROWSER_RUNS_TITLE, BrowserRunsSurface, browserRunsEnabled } from "@matrix-os/ui/browser-runs";
import { EmptyState } from "@matrix-os/ui/studio";
import "@matrix-os/ui/browser-runs.css";
import { registerBuiltinSurface } from "@/components/desktop/ws9-builtins";
import { SectionWindow } from "@/components/studio-sections/SectionWindow";
import { useShellFlagLookup } from "@/components/studio/use-shell-studio-flags";

/** The `__browser-runs__` window in Web Desktop and Web Canvas (Figma 84.15); off unless all three flags are on. */
export function BrowserRunsWindow() {
  const isFlagOn = useShellFlagLookup();
  if (!browserRunsEnabled(isFlagOn)) return <EmptyState icon={Lock} title={`${BROWSER_RUNS_TITLE} is off`} description="It isn't turned on for this Matrix." />;
  return <SectionWindow flag={BROWSER_RUNS_FLAG} title={BROWSER_RUNS_TITLE}><BrowserRunsSurface /></SectionWindow>;
}

registerBuiltinSurface(BROWSER_RUNS_BUILTIN_PATH, BrowserRunsWindow);

"use client";

import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { EmptyState } from "@matrix-os/ui/studio";
import "@matrix-os/ui/studio-section.css";
import "@matrix-os/ui/academy.css"; // WS-18 Academy
import { useShellFlagLookup } from "@/components/studio/use-shell-studio-flags";

/**
 * A section skeleton as a Web Desktop / Web Canvas built-in window. A window restored after its flag
 * turned off shows a plain notice instead of the surface.
 */
export function SectionWindow({ flag, title, children }: { flag: string; title: string; children: ReactNode }) {
  const isFlagOn = useShellFlagLookup();
  if (!isFlagOn(flag)) return <EmptyState icon={Lock} title={`${title} is off`} description="It isn't turned on for this Matrix." />;
  return <div className="h-full overflow-hidden" data-testid={`section-window-${flag}`}>{children}</div>;
}

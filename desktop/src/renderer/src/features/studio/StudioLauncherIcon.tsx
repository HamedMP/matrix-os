import { SquareTerminal } from "lucide-react";

/** Launcher tile for Studio, the third OS view (Figma 6.1 `3068:22006`). */
export function StudioLauncherIcon() {
  return (
    <span className="flex size-16 items-center justify-center rounded-[18px]" style={{ background: "var(--bg-elevated, var(--bg-app))", color: "var(--text-primary)", border: "1px solid var(--border-subtle)" }}>
      <SquareTerminal size={32} aria-hidden="true" />
    </span>
  );
}

"use client";

/**
 * The blackboard as the third Web OS view (spec 2797). Rendered by ShellHome in
 * place of Desktop while the mode is "blackboard" and the gateway gate is open.
 * The view switch is always on screen, so the owner can go back to Desktop or
 * Canvas from any state the board is in.
 */
import { MonitorIcon, LayoutGridIcon } from "@/lib/hugeicons";
import { useDesktopMode } from "@/stores/desktop-mode";
import { Blackboard } from "./Blackboard";

const VIEWS = [
  { mode: "desktop", label: "Desktop view", Icon: MonitorIcon },
  { mode: "canvas", label: "Canvas view", Icon: LayoutGridIcon },
] as const;

export function BlackboardSurface({ gatewayUrl }: { gatewayUrl: string }) {
  const setMode = useDesktopMode((state) => state.setMode);
  const chrome = (
    <nav aria-label="Workspace view" style={{ position: "fixed", top: 12, left: 12, zIndex: 20, display: "flex", gap: 4, padding: 4, borderRadius: 14, background: "var(--glass)", border: "1px solid var(--ln)" }}>
      {VIEWS.map(({ mode, label, Icon }) => (
        <button
          key={mode}
          type="button"
          aria-label={label}
          title={label}
          onClick={() => setMode(mode)}
          style={{ width: 36, height: 36, display: "grid", placeItems: "center", borderRadius: 10, border: 0, background: "transparent", color: "var(--mu)", cursor: "pointer" }}
        >
          <Icon size={16} aria-hidden />
        </button>
      ))}
    </nav>
  );
  // The gateway already decided this owner may use the blackboard, so no client flag is needed here.
  return <Blackboard gatewayUrl={gatewayUrl} chrome={chrome} />;
}

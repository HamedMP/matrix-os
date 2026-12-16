"use client";

/**
 * The blackboard as the third Web OS view (spec 2797). Rendered by ShellHome in
 * place of Desktop while the mode is "blackboard" and the gateway gate is open.
 * The view switch is always on screen so the owner can leave; the host layer
 * (composer, system button) replaces it in the next layer.
 */
import { DesktopViewMenu } from "@matrix-os/ui";
import { BlockThemeProvider } from "@matrix-os/blocks";
import { useDesktopMode } from "@/stores/desktop-mode";
import { showWebDesktop } from "@/lib/web-desktop-app-launch";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { useWebViewModes } from "./availability";

const DEFAULT_THEME = { preset: "night" } as const;

export function BlackboardSurface(_props: { gatewayUrl: string }) {
  const mode = useDesktopMode((state) => state.mode);
  const setMode = useDesktopMode((state) => state.setMode);
  const modes = useWebViewModes();
  return (
    <BlockThemeProvider theme={DEFAULT_THEME}>
      <main aria-label="Blackboard" className="absolute inset-0 bg-[var(--bg)] text-[var(--tx)]">
        <div className="fixed left-4 top-4" style={{ zIndex: SHELL_Z_INDEX.desktopHeader }}>
          <DesktopViewMenu mode={mode} modes={modes} onModeChange={setMode} onShowDesktop={() => showWebDesktop()} />
        </div>
      </main>
    </BlockThemeProvider>
  );
}

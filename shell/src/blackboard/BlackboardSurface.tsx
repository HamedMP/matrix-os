"use client";

/**
 * The blackboard as the third Web OS view (spec 2797). Rendered by ShellHome in
 * place of Desktop while the mode is "blackboard" and the gateway gate is open.
 * The board itself is shared with Electron Desktop (`BlackboardBoard`); this
 * file adds what Web owns: its query-token socket, view store, Settings dialog,
 * Chat client and `AppViewer` for apps, the Settings view with its protected
 * part, and the shared notification stack.
 */
import { useMemo, useState, type ReactNode } from "react";
import { AppViewer } from "@/components/AppViewer";
import { Settings } from "@/components/Settings";
import { ShellNotificationCard } from "@/components/ShellNotificationCard";
import { ShellNotificationPortal } from "@/components/ShellNotificationPortal";
import { ShellNotificationStack } from "@/components/ShellNotificationStack";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { createCanonicalShellChatClient } from "@/lib/canonical-chat-client";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
import { useDesktopMode } from "@/stores/desktop-mode";
import { useWebViewModes } from "./availability";
import { BlackboardFrame, useBlackboardBoard } from "./BlackboardBoard";
import { BlackboardHostProvider, type BlackboardHostServices } from "./host/host-context";
import { useSettingsSurface } from "./settings/useSettingsSurface";

const LAYERS = { views: SHELL_Z_INDEX.blackboardViews, host: SHELL_Z_INDEX.blackboardHost };
const socketUrl = () => buildAuthenticatedWebSocketUrl("/ws/blackboard", undefined, { requireToken: true });
const renderApp = (slug: string) => <AppViewer path={`matrix-app:${slug}`} />;
const chatClient = (gatewayUrl: string) => createCanonicalShellChatClient({ gatewayUrl });

/** Web's services for the shared board; also wraps host parts drawn on their own. */
export function WebBlackboardHost({ children }: { children: ReactNode }) {
  const mode = useDesktopMode((state) => state.mode);
  const setMode = useDesktopMode((state) => state.setMode);
  const modes = useWebViewModes();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const services = useMemo<BlackboardHostServices>(() => ({
    socketUrl,
    views: { mode, modes, setMode },
    openSettings: () => setSettingsOpen(true),
    renderApp,
    chatClient,
    layers: LAYERS,
  }), [mode, modes, setMode]);
  return (
    <BlackboardHostProvider services={services}>
      {children}
      {/* Mounted on demand: Settings is heavy and the board should not load it up front. */}
      {settingsOpen ? <Settings open onOpenChange={setSettingsOpen} defaultSection="agents-providers" /> : null}
    </BlackboardHostProvider>
  );
}

function WebBoard({ gatewayUrl }: { gatewayUrl: string }) {
  const board = useBlackboardBoard(gatewayUrl);
  const settings = useSettingsSurface(board.view);
  return (
    <BlackboardFrame
      board={board}
      ownerBlockFrames
      settings={settings}
      notice={<>
        {/* Desktop is not mounted here, so the blackboard hosts the shared notification stack. */}
        <ShellNotificationStack>{null}</ShellNotificationStack>
        {board.alert ? (
          <ShellNotificationPortal>
            <ShellNotificationCard role="alert" className="bb-toast" data-tone="error">{board.alert}</ShellNotificationCard>
          </ShellNotificationPortal>
        ) : null}
        {board.toast ? (
          <ShellNotificationPortal>
            <ShellNotificationCard role="status" className="bb-toast" data-tone={board.toast.tone === "failed" ? "error" : board.toast.tone ?? "done"}>{board.toast.message}</ShellNotificationCard>
          </ShellNotificationPortal>
        ) : null}
      </>}
    />
  );
}

export function BlackboardSurface({ gatewayUrl }: { gatewayUrl: string }) {
  return (
    <WebBlackboardHost>
      <WebBoard gatewayUrl={gatewayUrl} />
    </WebBlackboardHost>
  );
}

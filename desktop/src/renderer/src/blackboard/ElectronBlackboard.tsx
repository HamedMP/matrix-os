// The blackboard in Electron Desktop (spec 2797, stage 6). The board, its host
// layer and its compose client are the ones Web draws (shell/src/blackboard,
// imported like features/app-sites imports the shell's share popover); this
// file supplies only what Electron Desktop owns: the gateway path through the
// trusted core, its view store, its Settings, its Chat client and its
// notification host. The Settings view (Web's protected Settings sections drawn
// in the board) is Web's for now: here the system button opens Electron
// Desktop's own Settings.
//
// Apps inside a view (`app.window`, `app.live`) draw the blocks' "Opens in
// Matrix" placeholder here: Electron runs apps in main-process native views,
// which paint above the renderer and so would cover the host layer. Owner-made
// blocks keep their box and states but do not run: a srcdoc frame inherits the
// packaged renderer's `script-src 'self'`, so their scripts would be refused
// (checked against Electron 45). Versions, Undo, safe mode and host ops from
// blocks (`view.open`, `view.back`, `state.set`, `toast`) are the board's; a
// view's toast shows in Electron Desktop's own notification host.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { BlackboardFrame, useBlackboardBoard } from "../../../../../shell/src/blackboard/BlackboardBoard";
import { BlackboardHostProvider, type BlackboardChatClient, type BlackboardHostServices } from "../../../../../shell/src/blackboard/host/host-context";
import type { HostToast } from "../../../../../shell/src/blackboard/host/host-ops";
import type { ApiClient } from "../lib/api";
import { createCanonicalChatClient } from "../lib/canonical-chat-client";
import { Dialog } from "../design/primitives";
import SettingsView from "../features/settings/SettingsView";
import { useConnection } from "../stores/connection";
import { useNativeDesktopMode, useNativeViewModes } from "../stores/native-desktop-mode";
import { blackboardGatewayUrl, blackboardSocketUrl, probeBlackboard } from "./gateway";

/** Inside the blackboard's own stacking context, below every Electron dialog and popover. */
const LAYERS = { views: 1, host: 2 };
const NOTICE_ID = "blackboard-notice";
const TOAST_ID = "blackboard-toast";
const renderApp = () => null;

/** Shows the board's message in Electron Desktop's notification host while it stands. */
function BoardNotice({ text }: { text: string | null }) {
  useEffect(() => {
    if (!text) return undefined;
    toast.error(text, { id: NOTICE_ID, duration: Number.POSITIVE_INFINITY });
    return () => {
      toast.dismiss(NOTICE_ID);
    };
  }, [text]);
  return null;
}

/** Shows a view's `toast` in Electron Desktop's notification host; the board decides how long it stands. */
function BoardToast({ toast: shown }: { toast: HostToast | null }) {
  useEffect(() => {
    if (!shown) return undefined;
    const options = { id: TOAST_ID, duration: Number.POSITIVE_INFINITY };
    if (shown.tone === "failed") toast.error(shown.message, options);
    else if (shown.tone === "needs-you") toast.warning(shown.message, options);
    else toast.success(shown.message, options);
    return () => {
      toast.dismiss(TOAST_ID);
    };
  }, [shown]);
  return null;
}

function chatClientOf(api: ApiClient): BlackboardChatClient {
  const client = createCanonicalChatClient(api);
  return {
    detail: (chatId) => client.getDetail(chatId),
    submitApproval: (chatId, runId, approvalId, decision, clientRequestId, actionDigest) =>
      client.submitApproval(chatId, runId, approvalId, { clientRequestId, decision, ...(actionDigest ? { actionDigest } : {}) }),
  };
}

function ElectronBoard({ gatewayUrl }: { gatewayUrl: string }) {
  const board = useBlackboardBoard(gatewayUrl);
  // Settings opens Electron Desktop's own Settings, never a Settings view without its protected part.
  const { chats, home } = board.chats.places;
  return <BlackboardFrame board={board} ownerBlockFrames={false} places={{ chats, home }} notice={<><BoardNotice text={board.alert} /><BoardToast toast={board.toast} /></>} />;
}

export interface ElectronBlackboardProps {
  api: ApiClient;
  runtimeSlot: string;
  /** Changes with the account, computer or credential: the board starts over. */
  sessionKey: string;
}

export function ElectronBlackboard({ api, runtimeSlot, sessionKey }: ElectronBlackboardProps) {
  const mode = useNativeDesktopMode((state) => state.mode);
  const setMode = useNativeDesktopMode((state) => state.setMode);
  const modes = useNativeViewModes();
  const gate = useNativeDesktopMode((state) => state.blackboard);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const gatewayUrl = blackboardGatewayUrl(api.baseUrl, runtimeSlot);
  const services = useMemo<BlackboardHostServices>(() => ({
    socketUrl: async () => blackboardSocketUrl(gatewayUrl),
    views: { mode, modes, setMode },
    openSettings: () => setSettingsOpen(true),
    renderApp,
    chatClient: () => chatClientOf(api),
    layers: LAYERS,
  }), [api, gatewayUrl, mode, modes, setMode]);
  // Until the gateway answers, a saved blackboard preference shows nothing rather than Desktop.
  if (gate !== true) return <div className="absolute inset-0" aria-busy="true" />;
  return (
    <BlackboardHostProvider services={services}>
      <div data-electron-blackboard="" className="absolute inset-0" style={{ isolation: "isolate" }}>
        {/* A new computer or account is a new board: its socket, document and caches start over. */}
        <ElectronBoard key={sessionKey} gatewayUrl={gatewayUrl} />
      </div>
      {settingsOpen ? (
        <Dialog open onClose={() => setSettingsOpen(false)} title="Settings" placement="center" width={960} preserveTitlebar>
          <div className="flex h-[min(720px,calc(100vh-96px))] min-h-0 flex-col overflow-hidden">
            <SettingsView />
          </div>
        </Dialog>
      ) : null}
    </BlackboardHostProvider>
  );
}

/**
 * Electron Desktop's view slot: it asks the gateway whether the blackboard is
 * offered (again for each account and computer) and, while the blackboard is
 * the chosen view, draws it over the whole desktop area in place of the
 * desktop (`children`): no icons, windows or taskbar beside it.
 */
export default function NativeBlackboard({ sessionKey, children }: { sessionKey: string; children: ReactNode }) {
  const api = useConnection((state) => state.api);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const shown = useNativeDesktopMode((state) => state.mode === "blackboard");
  const settleBlackboard = useNativeDesktopMode((state) => state.settleBlackboard);
  useEffect(() => {
    if (!api) return undefined;
    const controller = new AbortController();
    void probeBlackboard(api, controller.signal).then((open) => {
      if (!controller.signal.aborted) settleBlackboard(open);
    });
    return () => controller.abort();
  }, [api, settleBlackboard]);
  if (!shown) return children;
  return api ? <ElectronBlackboard api={api} runtimeSlot={runtimeSlot} sessionKey={sessionKey} /> : null;
}

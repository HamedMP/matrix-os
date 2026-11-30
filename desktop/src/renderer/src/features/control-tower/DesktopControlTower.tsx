import { useMemo, useState } from "react";
import type { FactoryEmployee, FactoryRun } from "@matrix-os/contracts/factory/client";
import {
  ControlTower, controlTowerSelectionKey, createHttpControlTowerClient, createPlatformProvisioner,
  type ControlTowerClient, type SelectionStorage,
} from "@matrix-os/ui/control-tower";
import type { ApiClient } from "../../lib/api";
import { invoke } from "../../lib/operator";
import { openDesktopTextChatDraft } from "../../stores/company-drive-chat-draft";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { openChatIndex } from "../mission-control/navigation-roots";

const SELECTION_KEY = controlTowerSelectionKey("desktop");

function rendererStorage(): SelectionStorage | undefined {
  try {
    return window.localStorage;
  } catch (error: unknown) {
    console.warn("[control-tower] selection storage unavailable:", error instanceof Error ? error.name : typeof error);
    return undefined;
  }
}

function openExternal(url: string): void {
  if (!/^https:\/\//.test(url)) return;
  void invoke("shell:open-external", { url }).catch((error: unknown) => {
    console.warn("[control-tower] external open failed:", error instanceof Error ? error.name : typeof error);
  });
}

const HANDLE_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * Electron Desktop's Control Tower client. The coordinator lives on the main
 * computer. The trusted core binds the bearer to the selected computer, and the
 * platform routes an unrouted request by that bearer, so while another
 * computer is selected coordinator calls use the main computer's explicit
 * `/vm/<handle>/~runtime/primary` route. Hires post to the platform with the
 * device credential the trusted core injects for the platform host; the
 * renderer never sees it.
 */
export function createDesktopControlTowerClient(api: ApiClient, selected: { handle: string | null; runtimeSlot: string }): ControlTowerClient {
  const primary = api.forRuntime("primary");
  const fetchPrimary: typeof fetch = (input, init) => primary.fetchGateway(
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url, init,
  );
  const base = api.baseUrl.replace(/\/+$/, "");
  const pinned = selected.runtimeSlot !== "primary" && selected.handle && HANDLE_PATTERN.test(selected.handle);
  return createHttpControlTowerClient({
    gatewayUrl: pinned ? `${base}/vm/${selected.handle}/~runtime/primary` : base,
    fetch: fetchPrimary,
    provisioner: createPlatformProvisioner({ origin: base, fetch: fetchPrimary }),
  });
}

/**
 * Open Chat and Edit in Chat: a new Chat draft with Control Tower's starting
 * request in the composer. The factory files live on the main computer and the
 * draft binds to the selected computer, so while another computer is selected
 * Desktop switches to the main computer first; if the switch fails nothing opens.
 */
async function openChatWithPrompt(prompt: string): Promise<void> {
  try {
    const connection = useConnection.getState();
    if (connection.runtimeSlot !== "primary") await connection.selectRuntime("primary");
    if (!openDesktopTextChatDraft(prompt)) openChatIndex();
  } catch (error: unknown) {
    console.warn("[control-tower] chat draft unavailable:", error instanceof Error ? error.name : typeof error);
  }
}

/**
 * Open card: the run's card chat (from its thread), opened as its conversation; a
 * run without one opens nothing. Card chats live on the main computer, so while
 * another computer is selected Desktop switches to the main computer first; if
 * the switch fails nothing opens.
 */
async function openCardConversation(client: ControlTowerClient, run: FactoryRun): Promise<void> {
  try {
    const chatId = (await client.getRun(run.id)).thread?.chatId;
    if (!chatId) return;
    const connection = useConnection.getState();
    if (connection.runtimeSlot !== "primary") await connection.selectRuntime("primary");
    useTabs.getState().openTab({ kind: "work", title: "Chat", workRoute: "chat", chatId, chatView: "conversation", closable: false });
  } catch (error: unknown) {
    console.warn("[control-tower] card chat unavailable:", error instanceof Error ? error.name : typeof error);
  }
}

/** Electron Desktop adapter for the shared Control Tower. */
export function DesktopControlTower({ active = true, onOpenComputer }: {
  active?: boolean;
  /** Switches to an employee's computer; omitted, Open computer is disabled. */
  onOpenComputer?: (employee: FactoryEmployee) => void;
}) {
  const api = useConnection((state) => state.api);
  const handle = useConnection((state) => state.handle);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const client = useMemo(() => api ? createDesktopControlTowerClient(api, { handle, runtimeSlot }) : null, [api, handle, runtimeSlot]);
  const [storage] = useState(() => rendererStorage());
  if (!client) {
    return <p role="alert" className="px-6 py-16 text-center text-[13px]" style={{ color: "var(--text-secondary)" }}>
      Sign in to your Matrix computer to open Control Tower.
    </p>;
  }
  return <div className="flex h-full min-h-0 flex-col overflow-hidden" data-slot="desktop-control-tower">
    <ControlTower client={client} storage={storage} selectionKey={SELECTION_KEY} active={active}
      onOpenChat={(prompt: string) => { void openChatWithPrompt(prompt); }} onOpenComputer={onOpenComputer} onOpenUrl={openExternal}
      onOpenCard={(run: FactoryRun) => { void openCardConversation(client, run); }} />
  </div>;
}

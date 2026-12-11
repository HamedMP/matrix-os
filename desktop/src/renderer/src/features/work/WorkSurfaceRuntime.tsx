import { useDesktopArchiveStudio } from "../chat/use-desktop-archive-studio";
import type { Project } from "../../stores/board";
import { chatImportSourceVersionUrl } from "@matrix-os/ui";
import { useWorkAgentDraftRequest } from "./use-work-agent-draft-request";
import { CanonicalChatClientProvider } from "../chat/CanonicalChatClientContext";
import { useCompanyDriveChatHandoff } from "./use-company-drive-chat-handoff";
import { NativeAppChatNavigationHost } from "../chat/native-app-chat-navigation";
import { chatEventVersionUrl, chatFollowUpSuggestionsUrl, chatMessageVersionUrl, chatReadStateVersionUrl } from "@matrix-os/contracts";
import { ArchivedChatsPage, ChatAgentsWorkspace, type ChatAgentDraftRequest } from "@matrix-os/ui";
import {
  createCanonicalChatClient,
  createCanonicalChatEventSource,
  type CanonicalChatClient,
  type CanonicalChatEventSource,
} from "../../lib/canonical-chat-client";
import { useConnection } from "../../stores/connection";
import type { ApiClient } from "../../lib/api";
import type { CanonicalChatRecord } from "@matrix-os/contracts";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

interface WorkSurfaceRuntime {
  client: CanonicalChatClient | null;
  eventSource: CanonicalChatEventSource | null;
  projectedChatTitles: CanonicalChatTitleProjection[];
  projectChat: (record: CanonicalChatRecord) => void;
  agentDraftRequest: ChatAgentDraftRequest | null;
  requestAgentDraft: ReturnType<typeof useWorkAgentDraftRequest>["requestAgentDraft"];
  consumeAgentDraft: (id: number) => void;
}

export interface CanonicalChatTitleProjection {
  chatId: string;
  title: string;
  revision: number;
  titleVersion?: number;
}

const MAX_CHAT_TITLE_PROJECTIONS = 100;
const EMPTY_CHAT_TITLE_PROJECTIONS: CanonicalChatTitleProjection[] = [];

const WorkSurfaceRuntimeContext = createContext<WorkSurfaceRuntime | null>(null);

export function WorkSurfaceRuntimeProvider({ active, tabId, boundApi, children }: { active: boolean; tabId?: string; boundApi?: ApiClient; children: ReactNode }) {
  const connectedApi = useConnection((state) => state.api);
  const api = boundApi ?? connectedApi;
  const userId = useConnection(state => state.userId);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const [projection, setProjection] = useState<{
    client: CanonicalChatClient | null;
    titles: CanonicalChatTitleProjection[];
  } | null>(null);
  const pendingDisposalRef = useRef<{ source: CanonicalChatEventSource; cancelled: boolean } | null>(null);
  const client = useMemo(() => api ? createCanonicalChatClient(api, { sideChatSession: { authGeneration, runtimeSlot }, followUpSuggestions: true }) : null, [api, authGeneration, runtimeSlot]);
  const { agentDraftRequest, requestAgentDraft, consumeAgentDraft } = useWorkAgentDraftRequest();
  useCompanyDriveChatHandoff(active,tabId,requestAgentDraft);
  const eventSource = useMemo<CanonicalChatEventSource | null>(() => {
    if (!api || !active) return null;
    return createCanonicalChatEventSource({
      openStream({ cursor, signal }) {
        return api.openStream(chatImportSourceVersionUrl(chatEventVersionUrl(chatReadStateVersionUrl(chatFollowUpSuggestionsUrl(chatMessageVersionUrl("/api/chats/events", true))), "2")), {
          accept: "text/event-stream",
          signal,
          timeoutMs: 5 * 60 * 1000,
          headers: { "x-matrix-chat-protocol": "2", ...(cursor === undefined ? {} : { "last-event-id": String(cursor) }) },
        });
      },
    });
  }, [active, api, authGeneration, runtimeSlot]);

  useEffect(() => {
    const pendingDisposal = pendingDisposalRef.current;
    if (pendingDisposal?.source === eventSource) {
      pendingDisposal.cancelled = true;
      pendingDisposalRef.current = null;
    }
    if (!eventSource) return;
    void eventSource.start();
    return () => {
      const disposal = { source: eventSource, cancelled: false };
      pendingDisposalRef.current = disposal;
      queueMicrotask(() => {
        if (!disposal.cancelled) disposal.source.dispose();
        if (pendingDisposalRef.current === disposal) pendingDisposalRef.current = null;
      });
    };
  }, [eventSource]);

  const projectChat = useCallback((record: CanonicalChatRecord) => {
    setProjection((current) => {
      const titles = current?.client === client ? current.titles : [];
      const existing = titles.find((candidate) => candidate.chatId === record.chat.id);
      if (existing && ((existing.titleVersion ?? 0) > (record.chat.titleVersion ?? 0)
        || ((existing.titleVersion ?? 0) === (record.chat.titleVersion ?? 0) && existing.revision > record.chat.revision))) return current;
      return {
        client,
        titles: [
          ...titles.filter((candidate) => candidate.chatId !== record.chat.id),
          { chatId: record.chat.id, title: record.chat.title, titleVersion: record.chat.titleVersion, revision: record.chat.revision },
        ].slice(-MAX_CHAT_TITLE_PROJECTIONS),
      };
    });
  }, [client]);
  const projectedChatTitles = projection?.client === client ? projection.titles : EMPTY_CHAT_TITLE_PROJECTIONS;
  const value = useMemo(
    () => ({ client, eventSource, projectedChatTitles, projectChat, agentDraftRequest, requestAgentDraft, consumeAgentDraft }),
    [client, eventSource, projectChat, projectedChatTitles, agentDraftRequest, requestAgentDraft, consumeAgentDraft],
  );
  return <WorkArchiveProvider key={`${userId}:${runtimeSlot}:${authGeneration}`}><WorkSurfaceRuntimeContext.Provider value={value}>
    <CanonicalChatClientProvider api={api} client={client} runtimeSlot={runtimeSlot} authGeneration={authGeneration}>
      <ChatAgentsWorkspace>
        <NativeAppChatNavigationHost active={active} tabId={tabId} client={client} onStartChat={requestAgentDraft}
          runtimeSlot={runtimeSlot} authGeneration={authGeneration} />
        {children}
      </ChatAgentsWorkspace>
    </CanonicalChatClientProvider>
  </WorkSurfaceRuntimeContext.Provider></WorkArchiveProvider>;
}

export function useWorkSurfaceRuntime(): WorkSurfaceRuntime | null {
  return useContext(WorkSurfaceRuntimeContext);
}

const ArchiveNavigation = createContext<{ open: boolean; version: number; pageActionVersion: number; show(): void; close(): void; changed(source?: "page"): void } | null>(null);
export const useWorkArchiveNavigation = () => useContext(ArchiveNavigation);

export function WorkArchiveProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const [pageActionVersion, setPageActionVersion] = useState(0);
  const value = useMemo(() => ({ open, version, pageActionVersion, show: () => setOpen(true), close: () => setOpen(false), changed: (source?: "page") => {
    setVersion(value => value + 1);
    if (source === "page") setPageActionVersion(value => value + 1);
  } }), [open, version, pageActionVersion]);
  return <ArchiveNavigation.Provider value={value}>{children}</ArchiveNavigation.Provider>;
}

export function WorkArchiveOutlet({ client, projects, children, onOpenChat }: { client: CanonicalChatClient | null; projects: readonly Project[]; children: ReactNode; onOpenChat?(chatId: string): void }) {
  const archive = useWorkArchiveNavigation();
  // Studio "Open" after a restore closes the archive and opens the restored chat, as on Web.
  const archiveStudio = useDesktopArchiveStudio(onOpenChat ? (chatId) => { archive?.close(); onOpenChat(chatId); } : undefined);
  const showingArchive = Boolean(archive?.open && client);
  return <>
    <div hidden={showingArchive} className={showingArchive ? "hidden" : "contents"}>{children}</div>
    {showingArchive && client && archive ? <ArchivedChatsPage client={client} projects={projects} onChanged={() => archive.changed("page")} refreshVersion={archive.version} {...(archiveStudio ? { studio: archiveStudio } : {})}/> : null}
  </>;
}

export type SideChatDraftRequest = { id: number; chatId: string; text: string };
export const SideChatDraftContext = createContext<{
  pending: SideChatDraftRequest | null;
  request(chatId: string, text: string): void;
  consume(id: number): void;
} | null>(null);
export function useSideChatDraft() { return useContext(SideChatDraftContext); }

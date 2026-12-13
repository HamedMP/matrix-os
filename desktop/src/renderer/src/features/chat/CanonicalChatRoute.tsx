import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import type { ChatAgentDraftRequest } from "@matrix-os/ui";
import type { ApiClient, JsonRequestOptions } from "../../lib/api";
import {
  createCanonicalChatClient,
  type CanonicalChatEventSource,
} from "../../lib/canonical-chat-client";
import { diagnosticErrorKind } from "../../lib/errors";
import { useBoard } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useProjectView } from "../../stores/project-view";
import { useTabs } from "../../stores/tabs";
import { CanonicalChatWorkspace } from "./CanonicalChatWorkspace";
import { useScopedCanonicalChatClient } from "./CanonicalChatClientContext";

type CanonicalRouteAvailability = "checking" | "available" | "unavailable";

export function CanonicalChatRoute({
  api,
  projectId,
  tabId,
  initialChatId,
  initialView,
  sharedScopeId,
  sharedHeaderContainer,
  onSharedChatMetadata,
  onSharedChatUnavailable,
  draftRequest,
  onDraftConsumed,
  projectLabel,
  active,
  live = active,
  externalNavigation = false,
  fallback,
  inspector,
  renderInspector,
  inspectorExclusive = false,
  eventSource,
}: {
  api: ApiClient | null;
  projectId: string | null;
  tabId?: string;
  initialChatId?: string;
  initialView?: "index" | "draft" | "conversation";
  sharedScopeId?: string;
  sharedHeaderContainer?: HTMLElement | null;
  onSharedChatMetadata?: (metadata: { title: string; role: "owner" | "editor" | "viewer" }) => void;
  onSharedChatUnavailable?: (scopeId: string) => void;
  draftRequest?: ChatAgentDraftRequest | null;
  onDraftConsumed?: (id: number) => void;
  projectLabel?: string;
  active: boolean;
  live?: boolean;
  externalNavigation?: boolean;
  fallback: ReactNode;
  inspector?: ReactNode;
  renderInspector?: (detail: CanonicalChatDetailResponse) => ReactNode;
  inspectorExclusive?: boolean;
  eventSource?: Pick<CanonicalChatEventSource, "subscribe">;
}) {
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const latestApi = useRef(api);
  latestApi.current = api;
  const clientIdentity = api?.baseUrl
    ? `${api.baseUrl}\u0000${runtimeSlot}\u0000${authGeneration}`
    : null;
  const scopedClient = useScopedCanonicalChatClient(api, runtimeSlot, authGeneration);
  const localClient = useMemo(() => {
    if (!clientIdentity) return null;
    const currentApi = () => {
      if (!latestApi.current) throw new Error("ChatApiUnavailable");
      return latestApi.current;
    };
    const requestSession = { authGeneration, runtimeSlot };
    const sessionApi = api?.forSession?.(requestSession);
    return createCanonicalChatClient({
      get<T>(path: string, options?: JsonRequestOptions) {
        return options ? currentApi().get<T>(path, options) : currentApi().get<T>(path);
      },
      post<T>(path: string, body: unknown, options?: JsonRequestOptions) {
        return options ? currentApi().post<T>(path, body, options) : currentApi().post<T>(path, body);
      },
      patch<T>(path: string, body: unknown, options?: JsonRequestOptions) {
        return options ? currentApi().patch<T>(path, body, options) : currentApi().patch<T>(path, body);
      },
      delete<T>(path: string, body?: unknown, options?: JsonRequestOptions) {
        return options ? currentApi().delete<T>(path, body, options) : currentApi().delete<T>(path, body);
      },
      ...(sessionApi ? { forSession: () => sessionApi } : {}),
    }, { sideChatSession: requestSession, followUpSuggestions: true });
  }, [api, authGeneration, clientIdentity, runtimeSlot]);
  const client = scopedClient ?? localClient;
  const canonicalProjectId = useBoard((state) => {
    if (projectId === null) return null;
    return state.projects.find((project) => project.slug === projectId || project.id === projectId)?.id
      ?? projectId;
  });
  const routeKey = clientIdentity
    ? `${clientIdentity}\u0000${canonicalProjectId ?? "global"}`
    : null;
  const [availability, setAvailability] = useState<{
    routeKey: string | null;
    value: CanonicalRouteAvailability;
  }>(() => ({
    routeKey,
    value: routeKey ? "checking" : "unavailable",
  }));
  const currentAvailability: CanonicalRouteAvailability = availability.routeKey === routeKey
    ? availability.value
    : routeKey ? "checking" : "unavailable";
  const provenRoute = useRef<{
    client: ReturnType<typeof createCanonicalChatClient>;
    projectId: string | null;
  } | null>(null);

  useEffect(() => {
    let current = true;
    if (!client) {
      provenRoute.current = null;
      setAvailability({ routeKey: null, value: "unavailable" });
      return () => { current = false; };
    }
    if (!live) return () => { current = false; };
    if (sharedScopeId || externalNavigation) {
      setAvailability({ routeKey, value: "available" });
      return () => { current = false; };
    }
    if (
      provenRoute.current?.client === client
      && provenRoute.current.projectId === canonicalProjectId
    ) {
      setAvailability({ routeKey, value: "available" });
      return () => { current = false; };
    }
    setAvailability({ routeKey, value: "checking" });
    void client.list({ projectId: canonicalProjectId, limit: 1 }).then(() => {
      if (!current) return;
      provenRoute.current = { client, projectId: canonicalProjectId };
      setAvailability({ routeKey, value: "available" });
    }).catch((error: unknown) => {
      console.warn("[canonical-chat] route probe failed:", diagnosticErrorKind(error));
      if (!current) return;
      provenRoute.current = null;
      setAvailability({ routeKey, value: "unavailable" });
    });
    return () => { current = false; };
  }, [canonicalProjectId, client, live, routeKey, sharedScopeId, externalNavigation]);

  if (!client || (!sharedScopeId && currentAvailability === "unavailable")) return fallback;
  if (!sharedScopeId && currentAvailability === "checking") {
    return (
      <div
        role="status"
        aria-label="Loading chats"
        className="flex min-h-0 flex-1 items-center justify-center text-sm"
        style={{ color: "var(--text-tertiary)" }}
      >
        Loading chats…
      </div>
    );
  }
  return (
    <CanonicalChatWorkspace
      api={api ?? undefined}
      client={client}
      projectId={canonicalProjectId}
      initialChatId={initialChatId}
      initialView={initialView}
      sharedScopeId={sharedScopeId}
      sharedHeaderContainer={sharedHeaderContainer}
      onSharedChatMetadata={onSharedChatMetadata}
      onSharedChatUnavailable={onSharedChatUnavailable}
      draftRequest={draftRequest}
      onDraftConsumed={onDraftConsumed}
      projectLabel={projectLabel}
      active={active}
      live={live}
      eventSource={eventSource}
      externalNavigation={externalNavigation}
      inspector={inspector}
      renderInspector={renderInspector}
      inspectorExclusive={inspectorExclusive}
      onActiveChatChanged={(chatId, title) => {
        if (projectId === null) {
          if (tabId) {
            useTabs.getState().updateChatRoute(tabId, {
              title: title ?? "Chat",
              chatView: chatId ? "conversation" : "draft",
              ...(chatId ? { chatId } : {}),
            });
            return;
          }
          useTabs.getState().openTab({
            kind: "chat",
            title: title ?? "Chat",
            chatView: chatId ? "conversation" : "draft",
            ...(chatId ? { chatId } : {}),
            closable: false,
          });
          return;
        }
        useTabs.getState().openTab({
          kind: "project",
          projectSlug: projectId,
          title: projectLabel ?? projectId,
          ...(chatId ? { chatId } : {}),
          ...(chatId ? { chatTitle: title, chatView: "conversation" as const } : { chatView: "draft" as const }),
        });
      }}
      onProjectChanged={(chatId, targetProjectId, title) => {
        if (targetProjectId === null) {
          if (tabId) {
            useTabs.getState().updateChatRoute(tabId, {
              title,
              chatId,
              chatView: "conversation",
            });
            return;
          }
          useTabs.getState().openTab({ kind: "chat", title, chatId, closable: false });
          return;
        }
        const project = useBoard.getState().projects.find((candidate) => (
          candidate.id === targetProjectId || candidate.slug === targetProjectId
        ));
        const projectSlug = project?.slug ?? targetProjectId;
        useProjectView.getState().setView(projectSlug, "chats");
        useTabs.getState().openTab({
          kind: "project",
          projectSlug,
          chatId,
          title: project?.name ?? projectSlug,
        });
      }}
    />
  );
}

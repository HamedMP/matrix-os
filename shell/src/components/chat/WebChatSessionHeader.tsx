"use client";

import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { PanelLeftCloseIcon } from "@/lib/hugeicons";
import { ChatSharing } from "./ChatSharing";
import { ChatTitleEditor } from "./ChatTitleRename";
import { useWebChatTabChromeHost, type WebChatTabChromeSpec } from "./web-chat-tab-chrome";

/** What the Chat session header shows. Primitives only, so a hosted spec keeps its identity across renders. */
export interface WebChatSessionHeaderState {
  mobile: boolean;
  chatId?: string;
  title?: string;
  /** The project setup conversation, before the Chat has a title of its own. */
  setup: boolean;
  editing: boolean;
  renamePending: boolean;
  canRename: boolean;
  connected: boolean;
  /** The Chat inspector can open here (an open Chat with a side-chat client, not on a phone or in a shared view). */
  inspector: boolean;
  inspectorOpen: boolean;
  sharedView: boolean;
  sharedTitle?: string;
  sharedRole?: string;
  /** For Share…: a project Chat's access is its project's (spec 2789 §19 100.9). */
  projectId?: string;
  projectName?: string;
  computerLabel?: string;
}

export interface WebChatSessionHeaderActions {
  startRename(): void;
  cancelRename(): void;
  commitRename(title: string): void;
  toggleInspector(): void;
}

type SlotRef = (element: HTMLDivElement | null) => void;

function WebChatSessionTitleText({ state, actions, fallback }: {
  state: WebChatSessionHeaderState;
  actions: WebChatSessionHeaderActions;
  fallback?: string;
}) {
  const { chatId, title } = state;
  if (state.sharedView) return <span className="block truncate px-1.5">{state.sharedTitle ?? "Chat"}</span>;
  if (state.setup) return <span className="block truncate px-1.5">Project setup</span>;
  if (!chatId || !title) return fallback ? <span className="block truncate px-1.5">{fallback}</span> : null;
  if (state.editing) {
    return <ChatTitleEditor title={title} pending={state.renamePending} onCancel={actions.cancelRename} onCommit={actions.commitRename} />;
  }
  return (
    <button
      type="button"
      aria-label={`Rename ${title}`}
      title={title}
      disabled={!state.canRename || state.renamePending}
      className={`max-w-full truncate rounded px-1.5 py-0.5 text-left text-[15px] font-medium text-foreground outline-none enabled:hover:bg-[var(--bg-hover)] enabled:focus-visible:ring-2 enabled:focus-visible:ring-primary/40 ${state.mobile ? "min-h-11 py-2" : ""}`}
      onClick={actions.startRename}
    >
      {title}
    </button>
  );
}

function WebChatSessionTitle({ state, actions, fallback }: {
  state: WebChatSessionHeaderState;
  actions: WebChatSessionHeaderActions;
  fallback?: string;
}) {
  return (
    <div className="min-w-0 flex-1 text-left text-[15px] font-medium text-foreground">
      <WebChatSessionTitleText state={state} actions={actions} fallback={fallback} />
      {state.sharedView ? (
        <p className="truncate px-1.5 text-[10px] leading-3 text-muted-foreground">
          {state.sharedRole ? `Shared · ${state.sharedRole}` : "Shared session"}
        </p>
      ) : null}
    </div>
  );
}

function WebChatSessionActions({ state, actions, collaborationSlot }: {
  state: WebChatSessionHeaderState;
  actions: WebChatSessionHeaderActions;
  collaborationSlot: SlotRef;
}) {
  return (
    <>
      {!state.sharedView && state.chatId ? <ChatSharing key={state.chatId} chatId={state.chatId}
        chat={{ title: state.title, projectId: state.projectId, projectName: state.projectName }} computerName={state.computerLabel} /> : null}
      {state.inspector ? (
        <Button type="button" variant="ghost" size="sm" aria-label="Toggle chat inspector" aria-expanded={state.inspectorOpen} onClick={actions.toggleInspector}>
          <PanelLeftCloseIcon className="size-4 rotate-180" />
        </Button>
      ) : null}
      {state.sharedView ? <div ref={collaborationSlot} className="flex shrink-0 items-center" /> : null}
      {!state.connected ? <span className="text-[10px] text-destructive font-medium">Offline</span> : null}
    </>
  );
}

/** The standalone Web Chat's own session header: the Chat title on the left, sharing and the inspector on the right. */
export function WebChatSessionHeader({ leading, state, actions, collaborationSlot }: {
  leading: ReactNode;
  state: WebChatSessionHeaderState;
  actions: WebChatSessionHeaderActions;
  collaborationSlot: SlotRef;
}) {
  return (
    <header data-slot="chat-session-header" className={`flex items-center gap-2 px-3 ${state.mobile ? "surface-glass min-h-14 border-b" : "min-h-12"}`}>
      {leading}
      {/* Electron Desktop's pane title: the Chat name on the left; the model lives in the composer. */}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center">
          <WebChatSessionTitle state={state} actions={actions} />
        </div>
      </div>
      <WebChatSessionActions state={state} actions={actions} collaborationSlot={collaborationSlot} />
    </header>
  );
}

/**
 * Publishes the session header into Web Studio's Chat tab subheader (Figma 3b.2 `3036:1299`, D38: one subheader,
 * never two). Returns true while a host shows it, so the Chat renders no header of its own. The host re-renders on
 * every publish, so the spec is memoized on primitives and the actions it carries are stable forwarders.
 */
export function useWebChatTabChrome({ enabled, state, actions, collaborationSlot, projectName, computerLabel }: {
  enabled: boolean;
  state: WebChatSessionHeaderState;
  actions: WebChatSessionHeaderActions;
  collaborationSlot: SlotRef;
  projectName?: string;
  computerLabel?: string;
}): boolean {
  // "<project> · <computer>", from whichever parts are known.
  const context = [projectName, computerLabel].filter(Boolean).join(" · ") || undefined;
  const host = useWebChatTabChromeHost();
  const hosted = enabled && host !== null;
  const latest = useRef(actions);
  useLayoutEffect(() => { latest.current = actions; });
  const [stableActions] = useState<WebChatSessionHeaderActions>(() => ({
    startRename: () => latest.current.startRename(),
    cancelRename: () => latest.current.cancelRename(),
    commitRename: (title: string) => latest.current.commitRename(title),
    toggleInspector: () => latest.current.toggleInspector(),
  }));
  const { mobile, chatId, title, setup, editing, renamePending, canRename, connected, inspector, inspectorOpen, sharedView, sharedTitle, sharedRole,
    projectId, projectName: chatProjectName, computerLabel: chatComputerLabel } = state;
  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- the spec's identity is the publish trigger for a parent host that re-renders on every publish; tests and any non-compiled build need it stable to avoid a render loop.
  const spec = useMemo<WebChatTabChromeSpec | null>(() => {
    if (!hosted) return null;
    const view: WebChatSessionHeaderState = { mobile, chatId, title, setup, editing, renamePending, canRename, connected, inspector, inspectorOpen, sharedView, sharedTitle, sharedRole,
      projectId, projectName: chatProjectName, computerLabel: chatComputerLabel };
    return {
      title: <WebChatSessionTitle state={view} actions={stableActions} fallback="New chat" />,
      ...(context ? { context } : {}),
      rightActions: <WebChatSessionActions state={view} actions={stableActions} collaborationSlot={collaborationSlot} />,
    };
  }, [hosted, mobile, chatId, title, setup, editing, renamePending, canRename, connected, inspector, inspectorOpen, sharedView, sharedTitle, sharedRole,
    projectId, chatProjectName, chatComputerLabel, context, stableActions, collaborationSlot]);
  // Clears the host only when publishing ends, so a changed spec is one setChrome call, not a null and a spec.
  useLayoutEffect(() => {
    if (!host || !hosted) return;
    return () => host.setChrome(null);
  }, [host, hosted]);
  useLayoutEffect(() => {
    if (host && spec) host.setChrome(spec);
  }, [host, spec]);
  return hosted;
}

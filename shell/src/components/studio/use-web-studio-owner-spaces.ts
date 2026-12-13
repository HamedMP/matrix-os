"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useComputerBinding, type ComputerBinding } from "@matrix-os/ui/computers";
import { StudioSpaceItemSchema, studioSpaceItemKey, type StudioSpace, type StudioSpaceItem, type StudioSpaceMembership } from "@matrix-os/contracts/studio";
import {
  createStudioSpacesController, openStudioSpacePage, projectStudioOwnerSpaces, useStudioSpaces,
  type SidebarRow, type StudioScopeItemRow, type StudioSidebarOwnerSpace, type StudioSpacesController, type StudioSpacesSnapshot,
} from "@matrix-os/ui/studio";
import type { ChatState } from "@/hooks/useChatState";
import { getGatewayUrl } from "@/lib/gateway";
import { createWebStudioSpacesPort, WebStudioSpaceConflictError } from "@/lib/web-studio-spaces-client";
import type { SettingsSession } from "@/components/settings/sections/chat-defaults-session";

export interface WebStudioSpaceSession { ownerId: string; session: SettingsSession }

type OwnerSpacesController = StudioSpacesController<StudioSpace, StudioSpaceItem, StudioSpaceMembership>;

function matchingChatBinding(binding: ComputerBinding | null, ownerId: string | undefined, chatGateway: string | undefined) {
  // A cookie-routed Chat catalog cannot prove the runtime of the returned rows.
  if (!binding || binding.kind !== "hosted" || binding.target.ownerId !== ownerId || binding.signal.aborted) return null;
  if (!("gatewayUrl" in binding) || typeof binding.gatewayUrl !== "string" || binding.gatewayUrl !== chatGateway) return null;
  if (!("documentGatewayUrl" in binding) || binding.documentGatewayUrl !== binding.gatewayUrl) return null;
  return binding;
}

function useWebSpaceMemberships(controller: OwnerSpacesController, snapshot: StudioSpacesSnapshot<StudioSpace>,
  source: WebStudioSpaceSession | undefined, rows: readonly SidebarRow[], chat: ChatState | undefined) {
  const bindingState = useComputerBinding();
  const binding = bindingState.status === "bound" ? bindingState.binding : null;
  const chatBinding = matchingChatBinding(binding, source?.ownerId, chat?.gatewayUrl);
  const session = source?.session;
  const sessionKey = session?.key ?? null;
  const currentChat = chat?.isCurrentAuthority;
  const chatReady = chat?.navigationFresh === true && currentChat?.() === true;
  const conversations = chat?.conversations;
  const items = useMemo(() => {
    if (!chatBinding || !chatReady || !conversations) return [];
    const listed = new Set(conversations.filter((entry) => entry.canonicalRecord?.chat.id === entry.id).map((entry) => entry.id));
    return rows.flatMap((row) => {
      if (row.type !== "chat" || !listed.has(row.chat.id)) return [];
      const parsed = StudioSpaceItemSchema.safeParse({ kind: "chat", computer: { kind: "runtime", runtimeSlot: chatBinding.target.runtimeSlot }, chatId: row.chat.id });
      return parsed.success ? [{ row, item: parsed.data }] : [];
    });
  }, [chatBinding, chatReady, conversations, rows]);
  const canReadCurrentChat = () => Boolean(session?.isCurrent() && chatBinding && !chatBinding.signal.aborted
    && chatBinding.gatewayUrl === getGatewayUrl() && currentChat?.());
  const readMemberships = Boolean(sessionKey && canReadCurrentChat() && snapshot.status === "ready" && snapshot.spaces.length && items.length);
  const membershipRead = useQuery({
    queryKey: ["web-studio-space-memberships", sessionKey, chatBinding?.generation, chat?.authorityKey,
      snapshot.spaces.map(({ id, revision }) => [id, revision]), items.map(({ item }) => studioSpaceItemKey(item))],
    enabled: readMemberships,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!chatBinding || !canReadCurrentChat()) throw new DOMException("Space source changed", "AbortError");
      const combined = AbortSignal.any([signal, chatBinding.signal]);
      const memberships = await controller.members(items.map(({ item }) => item), combined);
      combined.throwIfAborted();
      if (!canReadCurrentChat()) throw new DOMException("Space source changed", "AbortError");
      return memberships;
    },
  });
  const knownEmpty = chatReady && canReadCurrentChat() && conversations?.length === 0;
  let status: NonNullable<StudioSidebarOwnerSpace["membersStatus"]> = "unavailable";
  if (bindingState.status === "connecting" || (readMemberships && membershipRead.isPending)) status = "pending";
  else if (knownEmpty || (readMemberships && membershipRead.isSuccess)) status = "ready";
  return {
    items,
    memberships: status === "ready" ? membershipRead.data ?? [] : [],
    status,
    retry: readMemberships && membershipRead.isError ? () => { if (canReadCurrentChat()) void membershipRead.refetch(); } : undefined,
    isCurrent: canReadCurrentChat,
  };
}

export function useWebStudioOwnerSpaces(source: WebStudioSpaceSession | undefined, rows: readonly SidebarRow[], chat: ChatState | undefined) {
  const [controller] = useState(createStudioSpacesController<StudioSpace, StudioSpaceItem, StudioSpaceMembership>);
  const [selection, setSelection] = useState<{ key: string; id: string } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const session = source?.session;
  const sessionKey = session?.isCurrent() ? session.key : null;
  const port = useMemo(() => session ? createWebStudioSpacesPort(session) : null, [session]);
  const snapshot = useStudioSpaces(controller, sessionKey, port);
  const scopeMembers = useWebSpaceMemberships(controller, snapshot, source, rows, chat);
  const spaces = projectStudioOwnerSpaces({ spaces: snapshot.spaces, items: scopeMembers.items, memberships: scopeMembers.memberships, itemKey: studioSpaceItemKey })
    .map((space) => ({ ...space, membersStatus: scopeMembers.status }));
  const canOpenRow = (row: StudioScopeItemRow, spaceId: string) => scopeMembers.isCurrent()
    && spaces.some(({ id, membersStatus, rows }) => id === spaceId && membersStatus === "ready" && rows.some((item) => item.key === row.key));
  const selectedId = selection?.key === sessionKey && spaces.some(({ id }) => id === selection.id) ? selection.id : null;
  const onSelectSpace = (id: string | null) => { setSelection(id && sessionKey ? { key: sessionKey, id } : null); };
  const onOpenSpace = (id: string) => {
    const space = spaces.find((value) => value.id === id);
    if (space && session?.isCurrent()) openStudioSpacePage({ spaceId: space.id, title: space.label });
  };
  const onPinSpace = (id: string, pinned: boolean) => {
    if (!sessionKey || !session?.isCurrent()) return;
    const authority = controller.captureAuthority();
    setFailure(null);
    void controller.setPinned(id, pinned).catch((error: unknown) => {
      if (!session.isCurrent() || controller.captureAuthority() !== authority) return;
      const message = error instanceof WebStudioSpaceConflictError ? error.message : "Couldn't update this Space. Try again.";
      setFailure({ key: sessionKey, message });
    });
  };
  return {
    status: snapshot.status,
    error: failure?.key === sessionKey ? failure.message : null,
    sidebar: sessionKey ? { spaces, selectedId, onSelectSpace, onOpenSpace, onPinSpace: snapshot.status === "ready" ? onPinSpace : undefined } : undefined,
    canOpenRow,
    retryMembers: scopeMembers.retry,
  };
}

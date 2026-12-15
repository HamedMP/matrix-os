"use client";

import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { useComputerBinding, type ComputerBinding } from "@matrix-os/ui/computers";
import { StudioSpaceItemSchema, studioSpaceItemKey, type StudioSpace, type StudioSpaceItem, type StudioSpaceMembership } from "@matrix-os/contracts/studio";
import {
  createStudioSpacesController, openStudioSpacePage, projectStudioOwnerSpaces, useStudioSpaces,
  type StudioScopeItemRow, type StudioSidebarOwnerSpace, type StudioSpacesController, type StudioSpacesSnapshot,
} from "@matrix-os/ui/studio";
import type { ChatState } from "@/hooks/useChatState";
import { createBoundCanonicalShellChatReader } from "@/lib/canonical-chat-bound-reader";
import { webChats } from "./web-studio-model";
import { getGatewayUrl } from "@/lib/gateway";
import { createWebStudioSpacesPort, WebStudioSpaceConflictError } from "@/lib/web-studio-spaces-client";
import type { SettingsSession } from "@/components/settings/sections/chat-defaults-session";

export interface WebStudioSpaceSession { ownerId: string; session: SettingsSession }

type OwnerSpacesController = StudioSpacesController<StudioSpace, StudioSpaceItem, StudioSpaceMembership>;

function matchingChatBinding(binding: ComputerBinding | null, ownerId: string | undefined) {
  if (!binding || binding.kind !== "hosted" || binding.target.ownerId !== ownerId || binding.signal.aborted || !binding.verifyTarget) return null;
  if (!("documentGatewayUrl" in binding) || binding.documentGatewayUrl !== getGatewayUrl()) return null;
  return binding;
}

function useWebSpaceMemberships(controller: OwnerSpacesController, snapshot: StudioSpacesSnapshot<StudioSpace>,
  source: WebStudioSpaceSession | undefined) {
  const bindingState = useComputerBinding();
  const binding = matchingChatBinding(bindingState.status === "bound" ? bindingState.binding : null, source?.ownerId);
  const session = source?.session;
  const [readerGeneration, setReaderGeneration] = useState(0);
  // The reader belongs to the verified computer, so an admitted Chat can keep it after leaving this Space.
  const readerScope = useMemo(() => binding && session ? {
    reader: createBoundCanonicalShellChatReader(binding), generation: readerGeneration,
  } : null, [binding, session, readerGeneration]);
  const reader = readerScope?.reader ?? null;
  const subscribeReader = useCallback((listener: () => void) => {
    reader?.signal.addEventListener("abort", listener, { once: true });
    return () => reader?.signal.removeEventListener("abort", listener);
  }, [reader]);
  const readerRetired = useSyncExternalStore(subscribeReader, () => reader?.signal.aborted === true, () => false);
  const sessionKey = session?.key ?? null;
  const canVerifyComputer = () => Boolean(session?.isCurrent() && reader && matchingChatBinding(binding, source?.ownerId) === binding);
  const canReadCurrentChat = () => Boolean(reader && !reader.signal.aborted && canVerifyComputer());
  const readCatalog = Boolean(sessionKey && canReadCurrentChat() && snapshot.status === "ready" && snapshot.spaces.length);
  const catalogRead = useQuery({
    queryKey: ["web-studio-space-chat-catalog", sessionKey, binding?.generation, binding?.target, readerScope?.generation],
    enabled: readCatalog, retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!reader || !canReadCurrentChat()) throw new DOMException("Space source changed", "AbortError");
      const catalog = await reader.navigation(signal);
      signal.throwIfAborted();
      if (!canReadCurrentChat()) throw new DOMException("Space source changed", "AbortError");
      return catalog;
    },
  });
  const items = useMemo(() => {
    if (!reader || !catalogRead.data) return [];
    const listed = catalogRead.data.items.filter(({ chat, persistence }) => persistence === "personal" && chat.lifecycle === "active");
    const chats = webChats(listed.map(({ chat }) => ({ id: chat.id, preview: chat.title, updatedAt: Date.parse(chat.activityAt ?? chat.createdAt) })), listed.length);
    return chats.flatMap((chat) => {
      const parsed = StudioSpaceItemSchema.safeParse({ kind: "chat", computer: { kind: "runtime", runtimeSlot: reader.target.runtimeSlot }, chatId: chat.id });
      const row = { type: "chat", key: `chat:${chat.id}`, chat, depth: 1, pinned: false } satisfies StudioScopeItemRow;
      return parsed.success ? [{ row, item: parsed.data }] : [];
    });
  }, [reader, catalogRead.data]);
  const readMemberships = readCatalog && catalogRead.isSuccess && items.length > 0;
  const membershipRead = useQuery({
    queryKey: ["web-studio-space-memberships", sessionKey, binding?.generation, binding?.target, readerScope?.generation,
      snapshot.spaces.map(({ id, revision }) => [id, revision]), items.map(({ item }) => studioSpaceItemKey(item))],
    enabled: readMemberships,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!reader || !binding?.verifyTarget || !canReadCurrentChat()) throw new DOMException("Space source changed", "AbortError");
      const combined = AbortSignal.any([signal, reader.signal]);
      const memberships = await controller.members(items.map(({ item }) => item), combined);
      combined.throwIfAborted();
      await binding.verifyTarget(combined);
      combined.throwIfAborted();
      if (!canReadCurrentChat()) throw new DOMException("Space source changed", "AbortError");
      return memberships;
    },
  });
  const knownEmpty = readCatalog && catalogRead.isSuccess && !catalogRead.data.truncated && items.length === 0;
  const { refetch: retryRead } = catalogRead.isError ? catalogRead : membershipRead;
  let status: NonNullable<StudioSidebarOwnerSpace["membersStatus"]> = "unavailable";
  if (bindingState.status === "connecting" || (readCatalog && catalogRead.isPending) || (readMemberships && membershipRead.isPending)) status = "pending";
  else if (knownEmpty || (readMemberships && membershipRead.isSuccess)) status = "ready";
  const retryRetiredReader = readerRetired && canVerifyComputer();
  const retryFailedRead = readCatalog && (catalogRead.isError || membershipRead.isError);
  return {
    items,
    memberships: status === "ready" ? membershipRead.data ?? [] : [],
    status,
    reader,
    truncated: catalogRead.data?.truncated ?? false,
    retry: retryRetiredReader || retryFailedRead ? () => {
      if (reader?.signal.aborted) {
        if (canVerifyComputer()) setReaderGeneration((generation) => generation + 1);
      } else if (canReadCurrentChat()) void retryRead();
    } : undefined,
    isCurrent: canReadCurrentChat,
  };
}

export function useWebStudioOwnerSpaces(source: WebStudioSpaceSession | undefined, chat: ChatState | undefined) {
  const [controller] = useState(createStudioSpacesController<StudioSpace, StudioSpaceItem, StudioSpaceMembership>);
  const [selection, setSelection] = useState<{ key: string; id: string } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const session = source?.session;
  const sessionKey = session?.isCurrent() ? session.key : null;
  const port = useMemo(() => session ? createWebStudioSpacesPort(session) : null, [session]);
  const snapshot = useStudioSpaces(controller, sessionKey, port);
  const scopeMembers = useWebSpaceMemberships(controller, snapshot, source);
  const spaces = projectStudioOwnerSpaces({ spaces: snapshot.spaces, items: scopeMembers.items, memberships: scopeMembers.memberships, itemKey: studioSpaceItemKey })
    .map((space) => ({ ...space, membersStatus: scopeMembers.truncated && scopeMembers.status === "ready" && space.rows.length === 0
      ? "unavailable" as const : scopeMembers.status }));
  const openBoundConversation = chat?.openBoundConversation;
  const canOpenRow = (row: StudioScopeItemRow, spaceId: string) => row.type === "chat" && Boolean(openBoundConversation)
    && scopeMembers.isCurrent() && spaces.some(({ id, membersStatus, rows }) => id === spaceId && membersStatus === "ready"
      && rows.some((item) => item.type === "chat" && item.key === row.key && item.chat.id === row.chat.id));
  const openMemberChat = async (row: StudioScopeItemRow, spaceId: string, signal: AbortSignal) => {
    if (signal.aborted || row.type !== "chat" || !scopeMembers.reader || !openBoundConversation || !canOpenRow(row, spaceId)) return false;
    return openBoundConversation(scopeMembers.reader, row.chat.id, { signal });
  };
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
    reader: scopeMembers.reader,
    openMemberChat,
    retryMembers: scopeMembers.retry,
  };
}

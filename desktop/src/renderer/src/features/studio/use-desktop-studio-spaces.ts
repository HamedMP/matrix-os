import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { z } from "zod/v4";
import {
  StudioSpaceItemSchema, StudioSpaceListResultSchema, StudioSpaceMembersResultSchema, StudioSpaceSchema, studioSpaceItemKey,
  type StudioSpace, type StudioSpaceItem, type StudioSpaceMembership,
} from "@matrix-os/contracts/studio";
import {
  createStudioSpacesController, openStudioSpacePage, projectStudioOwnerSpaces, useStudioSpaces,
  type SidebarRow, type StudioSpacesPort,
} from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import type { ShellSessionSummary } from "../../stores/shell-sessions";
import { captureStudioRuntime } from "./studio-terminal-launch";

type OwnerSpacePort = StudioSpacesPort<StudioSpace, StudioSpaceItem, StudioSpaceMembership>;
type SpaceEntry = { row: Extract<SidebarRow, { type: "session" }>; item: StudioSpaceItem };

function bindOwnerSpaces(computerId: string) {
  const binding = captureStudioRuntime(computerId);
  if (!binding) return null;
  const { client, current } = binding;

  async function request<T>(operation: "list" | "members" | "update", input: unknown, signal: AbortSignal, schema: z.ZodType<T>): Promise<T> {
    signal.throwIfAborted();
    if (!current()) throw new DOMException("Space owner session changed", "AbortError");
    const raw = await client.post<unknown>(`/api/v1/studio.spaces.${operation}`, input, { signal, maxBytes: 4 * 1024 * 1024 });
    signal.throwIfAborted();
    if (!current()) throw new DOMException("Space owner session changed", "AbortError");
    return z.strictObject({ ok: z.literal(true), result: schema }).parse(raw).result;
  }

  const port: OwnerSpacePort = {
    list: (input, { signal }) => request("list", input, signal, StudioSpaceListResultSchema),
    members: (input, { signal }) => request("members", input, signal, StudioSpaceMembersResultSchema),
    update: (input, { signal }) => request("update", input, signal, StudioSpaceSchema),
  };
  return { port, current };
}

export function useDesktopStudioSpaces({ authority, computerId, catalogAuthority, sessions, rows, openRow }: {
  authority: string | null;
  computerId: string;
  catalogAuthority: string | undefined;
  sessions: readonly ShellSessionSummary[];
  rows: readonly SidebarRow[];
  openRow(row: SidebarRow): void;
}) {
  const api = useConnection((state) => state.api);
  const [controller] = useState(createStudioSpacesController<StudioSpace, StudioSpaceItem, StudioSpaceMembership>);
  const binding = useMemo(() => api && authority ? bindOwnerSpaces(computerId) : null, [api, authority, computerId]);
  const snapshot = useStudioSpaces(controller, authority, binding?.port ?? null);
  const [selection, setSelection] = useState<{ port: OwnerSpacePort; id: string } | null>(null);
  const [memberRead, setMemberRead] = useState<{ port: OwnerSpacePort; entries: SpaceEntry[]; memberships: readonly StudioSpaceMembership[] } | null>(null);
  const ready = snapshot.status === "ready";
  const hasSpaces = ready && snapshot.spaces.length > 0;

  const entries = useMemo<SpaceEntry[]>(() => {
    if (!authority || catalogAuthority !== authority) return [];
    const live = new Map(sessions.filter((session) => session.status === "active" && session.incarnation).map((session) => [session.name, session]));
    const runtimeSlot = computerId.slice("computer:".length);
    return rows.flatMap((row) => {
      if (row.type !== "session" || row.computerId !== computerId) return [];
      const session = live.get(row.session.id);
      if (!session) return [];
      const item = StudioSpaceItemSchema.safeParse({ kind: "terminal", computer: { kind: "runtime", runtimeSlot },
        workspaceId: session.workspaceId, tabId: session.tabId, incarnation: session.incarnation });
      return item.success ? [{ row, item: item.data }] : [];
    });
  }, [authority, catalogAuthority, computerId, rows, sessions]);

  useEffect(() => {
    if (!binding || !hasSpaces || entries.length === 0) return;
    let active = true;
    void controller.members(entries.map(({ item }) => item)).then((memberships) => {
      if (active && binding.current()) setMemberRead({ port: binding.port, entries, memberships });
    }).catch((error: unknown) => {
      if (active && binding.current()) console.warn("[studio-spaces] Membership unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { active = false; };
  }, [binding, controller, entries, hasSpaces]);

  const spaces = useMemo(() => projectStudioOwnerSpaces({ spaces: snapshot.spaces, items: entries,
    memberships: binding && memberRead?.port === binding.port && memberRead.entries === entries ? memberRead.memberships : [],
    itemKey: studioSpaceItemKey }), [binding, entries, memberRead, snapshot.spaces]);

  function onOpenSpace(id: string) {
    const space = spaces.find((entry) => entry.id === id);
    if (ready && binding?.current() && space) openStudioSpacePage({ spaceId: id, title: space.label });
  }

  function onPinSpace(id: string, pinned: boolean) {
    if (!ready || !binding?.current()) return;
    void controller.setPinned(id, pinned).catch((error: unknown) => {
      if (!binding.current()) return;
      console.warn("[studio-spaces] Pin unavailable", error instanceof Error ? error.name : "UnknownError");
      toast.error("Couldn't update the Space pin.");
    });
  }

  return {
    sidebar: binding && hasSpaces ? {
      spaces,
      selectedId: selection?.port === binding.port ? selection.id : null,
      onSelectSpace(id: string | null) {
        if (binding.current()) setSelection(id ? { port: binding.port, id } : null);
      },
      onOpenSpace, onPinSpace,
    } : undefined,
    page: { spaces, status: snapshot.status, onOpen(row: SidebarRow) {
      if (ready && binding?.current() && spaces.some(({ rows }) => rows.some((item) => item === row))) openRow(row);
    } },
  };
}

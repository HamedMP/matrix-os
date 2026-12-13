import { useEffect, useRef, useState, type ReactNode } from "react";
import { TeamSharePicker, type TeamShareSelection } from "../team/TeamSharePicker.js";
import type { CollaborationApi } from "./ChatCollaboratorsDialog.js";
import { chatShareEligibility, publishStandaloneChatShare, type ChatShareEligibility } from "./chat-share-eligibility.js";
import { loadFolderShareMembers, type FolderShareMember } from "./folder-share-preparation.js";
import { useProjectSharing } from "./useProjectSharing.js";

/**
 * What a host supplies for Chat's team Share… (spec 2789 §19 100.9, ENG-767): transports and identities only.
 * `enabled` is the host's adapter switch AND the `team-chat-shares` flag; false keeps today's snapshot Share.
 */
export interface TeamChatShareHost {
  enabled: boolean;
  api: CollaborationApi;
  runtimeId: string | null;
  organization: { id: string; name?: string | null } | null;
  /** The signed-in owner, never offered as a recipient. */
  ownerActorId: string | null;
  chat: { title?: string | null; projectId?: string | null; projectName?: string | null };
  computerName?: string | null;
  layers?: { popover: number };
}

type Standalone = Extract<ChatShareEligibility, { mode: "standalone" }>;
type Surface =
  | { kind: "picker"; eligibility: Standalone; members: FolderShareMember[] }
  | { kind: "project"; projectId: string };

const CHANGED_NOTICE = "This Chat changed. Review the audience and share again.";
const PROJECT_NOTICE = "This Chat is part of a project now. Manage access from the project.";
const ACTIVE_WORK_NOTICE = "Wait for this Chat's current run to finish, then share again.";

/** The project's existing access manager, opened once for a project Chat. */
function ChatProjectAccess({ host, organizationId, projectId, onClose }: {
  host: TeamChatShareHost;
  organizationId: string | null;
  projectId: string;
  onClose(): void;
}) {
  const flow = useProjectSharing({
    api: host.api, runtimeId: host.runtimeId, organizationId, organizationName: host.organization?.name ?? null,
    projectId, projectName: host.chat.projectName || "this project", onClose,
    ...(host.layers ? { layers: host.layers } : {}),
  });
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    flow.start();
  }, [flow]);
  return <>
    {flow.error ? <span role="alert" className="absolute right-0 top-full z-50 mt-2 w-64 rounded-lg border bg-[var(--bg-surface,var(--background))] p-3 shadow-lg">{flow.errorMessage}</span> : null}
    {flow.dialogs}
  </>;
}

/**
 * Chat's team Share… behind one entry: a standalone Chat gets WS-11's picker, ready only after an eligible owner
 * preflight; a project Chat gets its project's access; anything else runs `fallback` (today's snapshot Share).
 * A refused publish keeps the picker open and refreshes eligibility, so a changed Chat asks for a fresh review.
 */
export function useTeamChatShare(host: TeamChatShareHost | undefined, chatId: string, fallback: () => void) {
  const [surface, setSurface] = useState<Surface | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const popover = useRef<HTMLDivElement>(null);
  const resolving = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const organizationId = host?.organization?.id ?? null;

  const resolve = () => chatShareEligibility({
    chat: { id: chatId, projectId: host?.chat.projectId ?? null }, flagEnabled: host?.enabled ?? false,
    organizationId, runtimeId: host?.runtimeId ?? null, api: host?.api ?? null,
  });

  const close = () => { setSurface(null); setNotice(null); };

  const start = async () => {
    if (!host?.enabled) { fallback(); return; }
    if (resolving.current) return;
    resolving.current = true;
    setPending(true);
    setNotice(null);
    try {
      const eligibility = await resolve();
      if (!alive.current) return;
      if (eligibility.mode === "unavailable") { fallback(); return; }
      if (eligibility.mode === "project") { setSurface({ kind: "project", projectId: eligibility.projectId }); return; }
      let members: FolderShareMember[] = [];
      if (organizationId) {
        try {
          members = await loadFolderShareMembers({ api: host.api, organizationId, ownerActorId: host.ownerActorId });
        } catch (error: unknown) {
          // The organization audience still works; people stay empty rather than unverified.
          console.warn("[chat-team-share] members unavailable", error instanceof Error ? error.name : "UnknownError");
        }
      }
      if (!alive.current) return;
      if (!eligibility.ready && eligibility.reason === "active_work") setNotice(ACTIVE_WORK_NOTICE);
      setSurface({ kind: "picker", eligibility, members });
    } finally {
      resolving.current = false;
      if (alive.current) setPending(false);
    }
  };

  const confirm = async (selection: TeamShareSelection) => {
    if (!host || surface?.kind !== "picker" || !surface.eligibility.ready) throw new Error("Chat share is not ready");
    const confirmed = surface.eligibility.preflight;
    try {
      await publishStandaloneChatShare({ api: host.api, selection, confirmationToken: confirmed.confirmationToken });
      if (alive.current) setNotice(null);
    } catch (error: unknown) {
      console.warn("[chat-team-share] publish refused", error instanceof Error ? error.name : "UnknownError");
      const next = await resolve();
      if (alive.current) {
        const eligibility: Standalone = next.mode === "standalone" ? next
          : { mode: "standalone", ready: false, reason: next.mode === "project" ? "project_access" : next.reason };
        setNotice(eligibility.ready
          ? eligibility.preflight.version !== confirmed.version ? CHANGED_NOTICE : null
          : eligibility.reason === "project_access" ? PROJECT_NOTICE
          : eligibility.reason === "active_work" ? ACTIVE_WORK_NOTICE : null);
        setSurface((current) => current?.kind === "picker" ? { ...current, eligibility } : current);
      }
      throw error;
    }
  };

  // Light dismiss: Escape or a press outside the popover closes the picker.
  const pickerOpen = surface?.kind === "picker";
  useEffect(() => {
    if (!pickerOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    const onPointer = (event: PointerEvent) => {
      if (popover.current && event.target instanceof Node && !popover.current.parentElement?.contains(event.target)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [pickerOpen]);

  let element: ReactNode = null;
  if (host && surface?.kind === "project") {
    element = <ChatProjectAccess key={surface.projectId} host={host} organizationId={organizationId} projectId={surface.projectId} onClose={close} />;
  } else if (host && surface?.kind === "picker" && host.organization && host.runtimeId) {
    const { eligibility } = surface;
    element = <div ref={popover} data-slot="team-chat-share" className="absolute right-0 top-full mt-2 grid gap-2"
      style={{ zIndex: host.layers?.popover ?? 50 }}>
      <TeamSharePicker
        organization={{ id: host.organization.id, name: host.organization.name || "your organization" }}
        resource={{
          kind: "chat", id: chatId, runtimeId: host.runtimeId,
          version: eligibility.ready ? eligibility.preflight.version : "unconfirmed",
          name: host.chat.title || "Chat", computerName: host.computerName || "This computer",
        }}
        members={surface.members}
        ready={eligibility.ready}
        onConfirm={confirm}
      />
      {notice ? <p role="status" className="rounded-lg border bg-[var(--bg-surface,var(--background))] p-3 text-xs">{notice}</p> : null}
    </div>;
  }

  return {
    open: surface !== null,
    pending,
    start: () => { void start(); },
    close,
    element,
  };
}

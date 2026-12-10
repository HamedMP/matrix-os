import { useEffect, useId, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Users } from "lucide-react";
import { z } from "zod/v4";
import { isHomeRelativeFolderPath } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import { randomUUID } from "../../random-uuid.js";
import { loadFolderShareMembers, readFolderShareVersion, type FolderShareMember } from "../../collaboration/folder-share-preparation.js";
import { TeamSharePicker, type TeamShareSelection } from "../../team/TeamSharePicker.js";

/** WS-4's POST /api/projects/folder-target answer, reduced: the canonical folder it registered, or the refusal code. */
export type FolderRegistration = { ok: true; path: string; projectId: string } | { ok: false; code: string };

const REGISTER_TIMEOUT_MS = 15_000;
const SAFE_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const KNOWN_CODES = new Set(["folder_project_limit", "invalid_project_path", "invalid_request", "project_identity_conflict", "forbidden", "unavailable"]);
const FolderTargetSchema = z.object({ path: z.string().min(1).max(4_096), projectId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/) });

/**
 * Reads WS-4's folder-target reply: `{ path, projectId }` (path canonical, home-relative) or `{ error: { code } }`.
 * A malformed, unsafe or unknown answer is `unavailable`; the server's message is never kept.
 */
export function folderRegistrationFromResponse(status: number, body: unknown): FolderRegistration {
  if (status >= 200 && status < 300) {
    const parsed = FolderTargetSchema.safeParse(body);
    return parsed.success && isHomeRelativeFolderPath(parsed.data.path)
      ? { ok: true, path: parsed.data.path, projectId: parsed.data.projectId }
      : { ok: false, code: "unavailable" };
  }
  const code = typeof body === "object" && body !== null && typeof (body as { error?: { code?: unknown } }).error?.code === "string"
    ? (body as { error: { code: string } }).error.code : "unavailable";
  return { ok: false, code: SAFE_CODE.test(code) && KNOWN_CODES.has(code) ? code : "unavailable" };
}
const REOPEN_MESSAGE = "This folder resolved to a different location. Reopen it, then share again.";
const UNAVAILABLE_MESSAGE = "Couldn't prepare this folder for sharing. Check that its computer is online, then try again.";

/** Fixed copy per registration refusal; never the server's text. */
export function folderShareErrorMessage(code: string): string {
  switch (code) {
    case "folder_project_limit": return "This computer already has as many folder projects as it allows. Remove one, then share again.";
    case "invalid_project_path":
    case "invalid_request": return "This folder can't be shared. Your home folder, managed project folders and worktree folders stay private.";
    case "project_identity_conflict": return "This folder's project needs repair before it can be shared.";
    case "forbidden": return "This account can't share folders on this computer. Switch to the computer's owner, then try again.";
    default: return UNAVAILABLE_MESSAGE;
  }
}

const MISMATCH_MESSAGE = "This folder is shared with another organization. Select that organization to manage sharing. Access has not changed.";
const REVIEW_ITEMS = 50;

/** WS-15's proposed audience for the folder grant-confirm producer (requests/ws15-eng767-folder-grant-confirm.md). */
export type FolderShareAudience =
  | { kind: "members"; members: { actorId: string; preset: "viewer" | "contributor" }[] }
  | { kind: "organization"; preset: "viewer" | "contributor" };

/** The reviewed inventory of the selected root and the confirmation it is bound to (WS-15 preflight). */
export interface FolderShareReview {
  items: readonly { path: string; kind: "file" | "folder" }[];
  total: number;
  expectedRevisions: Readonly<Record<string, string>>;
  confirmationToken: string;
}

/**
 * WS-15's exact-root folder grant-confirm port: preflight with the chosen audience returns the review; publish commits
 * only that confirmation. Absent until the reviewed authority is mounted, so the picker stays unavailable.
 */
export interface FolderShareAuthority {
  preflight(input: { folderProjectId: string; organizationId: string; audience: FolderShareAudience }, signal: AbortSignal): Promise<FolderShareReview>;
  publish(input: {
    folderProjectId: string; organizationId: string; expectedRevisions: Readonly<Record<string, string>>; confirmationToken: string; clientRequestId: string;
  }, signal: AbortSignal): Promise<void>;
}

interface SharingApi {
  get(path: string): Promise<unknown>;
  post(path: string, body: unknown): Promise<unknown>;
}

interface Prepared { projectId: string; version: string; members: FolderShareMember[] }
interface Reviewing { selection: TeamShareSelection; review: FolderShareReview; controller: AbortController; resolve(): void; reject(error: unknown): void }

function preset(role: TeamShareSelection["role"]): "viewer" | "contributor" {
  return role === "editor" ? "contributor" : "viewer";
}

/** The picker's selection as WS-15's audience: Viewer and Editor map to the viewer and contributor presets. */
export function folderShareAudience(selection: TeamShareSelection): FolderShareAudience {
  return selection.audience.kind === "organization"
    ? { kind: "organization", preset: preset(selection.role) }
    : { kind: "members", members: selection.audience.actorIds.map((actorId) => ({ actorId, preset: preset(selection.role) })) };
}

function abort(): DOMException {
  return new DOMException("Share review closed", "AbortError");
}

function audienceText(selection: TeamShareSelection, organizationName: string): string {
  const role = selection.role === "editor" ? "Editor" : "Viewer";
  if (selection.audience.kind === "organization") return `Everyone in ${organizationName} · ${role}`;
  const count = selection.audience.actorIds.length;
  return `${count} ${count === 1 ? "person" : "people"} · ${role}`;
}

function FolderShareReviewStage({ path, organizationName, reviewing, onBack, onConfirm }: {
  path: string; organizationName: string; reviewing: Reviewing; onBack(): void; onConfirm(): Promise<void>;
}) {
  const titleId = useId();
  const [state, setState] = useState<"idle" | "pending" | "error">("idle");
  const { review, selection } = reviewing;
  const shown = review.items.slice(0, REVIEW_ITEMS);
  const more = Math.max(0, review.total - shown.length);
  const confirm = async () => {
    if (state === "pending") return;
    setState("pending");
    try { await onConfirm(); }
    catch (error: unknown) {
      console.warn("[studio] folder share: publish failed", error instanceof Error ? error.name : "UnknownError");
      setState("error");
    }
  };
  return (
    <section className="ph-no-capture st-folder-share-review" aria-labelledby={titleId}>
      <h2 id={titleId}>Review before sharing</h2>
      <p className="st-folder-share-review-meta">{path} · {audienceText(selection, organizationName)}</p>
      <ul aria-label="What they'll see">
        {shown.map((item) => <li key={item.path}>{item.path}{item.kind === "folder" ? "/" : ""}</li>)}
      </ul>
      {more > 0 ? <p className="st-folder-share-review-meta">and {more} more</p> : null}
      {state === "error" ? <p role="alert">Couldn't share this folder. Its contents or the audience may have changed. Go back and try again.</p> : null}
      <footer>
        <Button tone="studio" variant="outline" size="md" disabled={state === "pending"} onClick={onBack}>Back</Button>
        <Button tone="studio" size="md" disabled={state === "pending" || state === "error"} onClick={() => { void confirm(); }}>
          {state === "pending" ? "Sharing…" : "Confirm and share"}
        </Button>
      </footer>
    </section>
  );
}

/**
 * Share… for a folder (Figma 100.1, ENG-767 TS-02), one anchored popover in two stages. Every click registers the
 * exact selected folder (WS-4 folder-target), checks the returned canonical path is the selected one, reads that
 * project's preflight revision and the organization's verified members (owner excluded), then shows WS-11's
 * picker. Its Share runs WS-15's audience-bound preflight and stages the reviewed inventory in the same popover;
 * only that stage's confirmation publishes, and only then does the picker say Shared. Back rejects with AbortError
 * (the picker returns to idle). Without an `authority` the picker is unavailable; there is no legacy fallback.
 */
export function FolderShareButton({ api, runtimeId, organization, ownerActorId, computerName, path, folderName, register, onRegistered, authority, layers, shareRequest = 0 }: {
  api: SharingApi;
  runtimeId: string | null;
  /** The verified selected organization; Share is unavailable without one. */
  organization: { id: string; name: string } | null;
  /** The authenticated owner, left out of the members. */
  ownerActorId: string | null;
  computerName: string;
  /** The folder page's canonical home-relative path. */
  path: string;
  folderName: string;
  register(signal: AbortSignal): Promise<FolderRegistration>;
  onRegistered?(projectId: string): void;
  authority?: FolderShareAuthority;
  layers?: { popover: number };
  /** Bumped by the page for a Share… started elsewhere (sidebar row); each new value starts the flow once. */
  shareRequest?: number;
}) {
  const [preparing, setPreparing] = useState(false);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [reviewing, setReviewing] = useState<Reviewing | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const ready = runtimeId !== null && organization !== null && ownerActorId !== null;

  const close = () => {
    if (reviewing) { reviewing.controller.abort(); reviewing.reject(abort()); }
    setReviewing(null);
    setPrepared(null);
  };

  const share = async () => {
    if (preparing || prepared || runtimeId === null || organization === null || ownerActorId === null) return;
    setPreparing(true);
    setMessage(null);
    try {
      const result = await register(AbortSignal.timeout(REGISTER_TIMEOUT_MS));
      if (!result.ok) { setMessage(folderShareErrorMessage(result.code)); return; }
      if (result.path !== path) { setMessage(REOPEN_MESSAGE); return; }
      onRegistered?.(result.projectId);
      const version = await readFolderShareVersion({ api, runtimeId, projectId: result.projectId, organizationId: organization.id });
      if (!version.ok) { setMessage(version.reason === "organization_mismatch" ? MISMATCH_MESSAGE : UNAVAILABLE_MESSAGE); return; }
      const members = await loadFolderShareMembers({ api, organizationId: organization.id, ownerActorId });
      setPrepared({ projectId: result.projectId, version: version.version, members });
    } catch (error: unknown) {
      console.warn("[studio] folder share: preparation failed", error instanceof Error ? error.name : "UnknownError");
      setMessage(UNAVAILABLE_MESSAGE);
    } finally {
      setPreparing(false);
    }
  };

  const handledRequest = useRef(0);
  // No dependency list: `share` is rebuilt each render; the ref makes each request start the flow once, when ready.
  useEffect(() => {
    if (shareRequest === 0 || shareRequest === handledRequest.current || !ready) return;
    handledRequest.current = shareRequest;
    void share();
  });

  const startReview = async (selection: TeamShareSelection) => {
    if (!authority || !prepared || !organization) throw new Error("Folder share authority unavailable");
    const controller = new AbortController();
    const review = await authority.preflight({ folderProjectId: prepared.projectId, organizationId: organization.id, audience: folderShareAudience(selection) }, controller.signal);
    // Pending until the review stage confirms (resolve: the picker says Shared) or goes Back (AbortError: idle).
    await new Promise<void>((resolve, reject) => { setReviewing({ selection, review, controller, resolve, reject }); });
  };

  const back = () => {
    reviewing?.controller.abort();
    reviewing?.reject(abort());
    setReviewing(null);
  };

  const publish = async () => {
    if (!authority || !prepared || !organization || !reviewing) throw new Error("Folder share authority unavailable");
    await authority.publish({
      folderProjectId: prepared.projectId, organizationId: organization.id, expectedRevisions: reviewing.review.expectedRevisions,
      confirmationToken: reviewing.review.confirmationToken, clientRequestId: randomUUID(),
    }, reviewing.controller.signal);
    reviewing.resolve();
    setReviewing(null);
  };

  return (
    <Popover.Root open={prepared !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <Popover.Anchor asChild>
        <span className="st-folder-share">
          <Button tone="studio" variant="outline" size="sm" aria-label="Share folder" aria-expanded={prepared !== null}
            disabled={preparing || !ready} onClick={() => { if (prepared) close(); else void share(); }}>
            <Users aria-hidden />{preparing ? "Preparing share…" : "Share"}
          </Button>
          {message ? <span role="alert" className="st-folder-share-alert">{message}</span> : null}
        </span>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content className="st-root st-menu st-folder-share-popover" side="bottom" align="end" sideOffset={6}
          {...(layers ? { style: { zIndex: layers.popover } } : {})}>
          {prepared && organization ? (
            <>
              <div hidden={reviewing !== null}>
                <TeamSharePicker organization={organization} members={prepared.members} ready={authority !== undefined}
                  resource={{ kind: "folder", id: prepared.projectId, runtimeId: runtimeId ?? "", version: prepared.version, name: folderName, computerName, path }}
                  onConfirm={startReview} onDismiss={close} />
              </div>
              {reviewing ? <FolderShareReviewStage path={path} organizationName={organization.name} reviewing={reviewing} onBack={back} onConfirm={publish} /> : null}
            </>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

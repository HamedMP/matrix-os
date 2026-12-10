import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Users } from "lucide-react";
import { z } from "zod/v4";
import { isHomeRelativeFolderPath } from "@matrix-os/contracts/studio";
import { Button } from "../../Button.js";
import type { CollaborationApi } from "../../collaboration/ChatCollaboratorsDialog.js";
import { useProjectSharing } from "../../collaboration/useProjectSharing.js";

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

interface FlowHandle { start(): void; close(): void }
interface FlowState { open: boolean; pending: boolean; errorMessage: string | null }

/** The existing whole-root project share (preflight → inventory → confirm → publish) for one registered project. */
function FolderShareFlow({ ref, api, runtimeId, organizationId, organizationName, projectId, projectName, layers, onState }: {
  ref: Ref<FlowHandle>;
  api: CollaborationApi;
  runtimeId: string;
  organizationId: string;
  organizationName?: string | null;
  projectId: string;
  projectName: string;
  layers?: { popover: number };
  onState(state: FlowState): void;
}) {
  const flow = useProjectSharing({ api, runtimeId, organizationId, organizationName: organizationName ?? null, projectId, projectName, ...(layers ? { layers } : {}) });
  useImperativeHandle(ref, () => ({ start: flow.start, close: flow.close }), [flow.start, flow.close]);
  // Mounted by a Share click for this project, so the flow starts once on mount.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    flow.start();
  }, [flow]);
  const { open, pending, error, errorMessage } = flow;
  useEffect(() => { onState({ open, pending, errorMessage: error ? errorMessage : null }); }, [open, pending, error, errorMessage, onState]);
  return <>{flow.dialogs}</>;
}

/**
 * Share… for a folder (Figma 100.1, ENG-767 TS-02). Every click registers the exact selected folder first through the
 * host's `register` (WS-4 folder-target: reuses or creates that folder's own project, never an enclosing one), checks
 * the canonical path it returns is the selected folder, and only then opens the existing project share for that
 * project, whose inventory is the folder's own contents.
 */
export function FolderShareButton({ api, runtimeId, organizationId, organizationName, path, folderName, register, onRegistered, layers, shareRequest = 0 }: {
  api: CollaborationApi;
  runtimeId: string | null;
  organizationId: string | null;
  organizationName?: string | null;
  /** The folder page's canonical home-relative path. */
  path: string;
  folderName: string;
  register(signal: AbortSignal): Promise<FolderRegistration>;
  onRegistered?(projectId: string): void;
  layers?: { popover: number };
  /** Bumped by the page for a Share… started elsewhere (sidebar row); each new value starts the flow once. */
  shareRequest?: number;
}) {
  const [projectId, setProjectId] = useState<string | null>(null);
  const [registering, setRegistering] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [flowState, setFlowState] = useState<FlowState>({ open: false, pending: false, errorMessage: null });
  const flow = useRef<FlowHandle>(null);
  const onFlowState = useCallback((state: FlowState) => setFlowState(state), []);
  const ready = runtimeId !== null && organizationId !== null;
  const busy = registering || flowState.pending;

  const share = async () => {
    if (busy || !ready || flowState.open) return;
    setRegistering(true);
    setMessage(null);
    try {
      const result = await register(AbortSignal.timeout(REGISTER_TIMEOUT_MS));
      if (!result.ok) { setMessage(folderShareErrorMessage(result.code)); return; }
      if (result.path !== path) { setMessage(REOPEN_MESSAGE); return; }
      onRegistered?.(result.projectId);
      if (result.projectId === projectId && flow.current) flow.current.start();
      else setProjectId(result.projectId);
    } catch (error: unknown) {
      console.warn("[studio] folder share: registration failed", error instanceof Error ? error.name : "UnknownError");
      setMessage(UNAVAILABLE_MESSAGE);
    } finally {
      setRegistering(false);
    }
  };

  const handledRequest = useRef(0);
  // No dependency list: `share` is rebuilt each render; the ref makes each request start the flow once, when ready.
  useEffect(() => {
    if (shareRequest === 0 || shareRequest === handledRequest.current || !ready) return;
    handledRequest.current = shareRequest;
    void share();
  });

  const alert = message ?? flowState.errorMessage;
  return (
    <span className="st-folder-share">
      <Button tone="studio" variant="outline" size="sm" aria-label="Share folder" aria-expanded={flowState.open}
        disabled={busy || !ready} onClick={() => { if (flowState.open) flow.current?.close(); else void share(); }}>
        <Users aria-hidden />{registering ? "Preparing share…" : "Share"}
      </Button>
      {alert ? <span role="alert" className="st-folder-share-alert">{alert}</span> : null}
      {projectId && runtimeId && organizationId ? (
        <FolderShareFlow key={projectId} ref={flow} api={api} runtimeId={runtimeId} organizationId={organizationId}
          organizationName={organizationName ?? null} projectId={projectId} projectName={folderName}
          {...(layers ? { layers } : {})} onState={onFlowState} />
      ) : null}
    </span>
  );
}

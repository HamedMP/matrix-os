import { useCallback, useEffect, useRef, useState } from "react";
import { BoardSaveError, listBoards, loadBoard, newDocument, saveBoard, type BoardDraft, type BoardSession } from "./board-data";
import type { WhiteboardDraftApi, WhiteboardDraftHeader } from "@matrix-os/contracts/whiteboard-drafts";
import { encodeDeviceDraft, listDeviceDrafts, readDeviceDraft } from "./device-drafts";
import { mergeSharedBoard } from "./merge-shared-board";
import { normalizeBoardName, type BoardMeta } from "./whiteboard-model";

type Database = NonNullable<NonNullable<Window["MatrixOS"]>["db"]>;
type SaveStatus = "idle" | "pending" | "saving" | "saved" | "local" | "error";
type WorkingBoard = {
  saved: BoardSession;
  fingerprint: string | null;
  editorId: string;
  draft: { data: BoardDraft; revision: string } | null;
  flight: Promise<boolean> | null;
  deleting: boolean;
  draftId: string;
  name: string;
  cached: { revision: string; baseRevision: string | null } | null;
  cacheFlight: Promise<boolean> | null;
  restoredFrom: WhiteboardDraftHeader | null;
};

const AUTOSAVE_MS = 650;
const DRAFT_CHECKPOINT_MS = 120;

function editorSession(session: BoardSession, editorId: string) {
  return { ...session, editorId, initialData: {
    ...session.initialData, elements: structuredClone(session.initialData.elements),
  } };
}

export function useBoardWorkspace(db: Database, draftApi?: WhiteboardDraftApi, shared = false) {
  const [boards, setBoards] = useState<BoardMeta[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [board, setBoard] = useState<(BoardSession & { editorId: string }) | null>(null);
  const [boardName, setBoardName] = useState("Untitled board");
  const [busy, setBusy] = useState(true);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [deviceDrafts, setDeviceDrafts] = useState<WhiteboardDraftHeader[]>([]);

  const operation = useRef(false);
  const mounted = useRef(false);
  const working = useRef<WorkingBoard | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listGeneration = useRef(0);
  const checkpointTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sharedRefreshAfterSave = useRef<(() => void) | null>(null);

  const clearTimer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const refresh = useCallback(async (offset = 0) => {
    const generation = ++listGeneration.current;
    const result = await listBoards(db, offset);
    if (!mounted.current || listGeneration.current !== generation) return result.boards;
    setBoards((current) => offset ? [
      ...current, ...result.boards.filter((incoming) => !current.some(({ id }) => id === incoming.id)),
    ] : result.boards);
    setHasMore(result.hasMore);
    return result.boards;
  }, [db]);

  const showError = useCallback((cause: unknown, message: string) => {
    console.warn("[whiteboard]", cause instanceof Error ? cause.name : "UnknownError");
    if (mounted.current) setError(message);
  }, []);

  const activate = useCallback((next: BoardSession | null, name = "Untitled board") => {
    const editorId = crypto.randomUUID();
    working.current = next ? {
      saved: next, name, draft: null, flight: null, fingerprint: null, deleting: false,
      editorId, draftId: editorId, cacheFlight: null, cached: null, restoredFrom: null,
    } : null;
    setBoard(next ? editorSession(next, editorId) : null);
    setBoardName(name);
    setStatus("idle");
    setConflict(false);
    setError(null);
  }, []);

  const refreshDeviceDrafts = useCallback(async () => {
    if (!draftApi) return;
    try {
      const drafts = await listDeviceDrafts(draftApi);
      if (mounted.current) setDeviceDrafts(drafts);
    } catch (cause) {
      console.warn("[whiteboard] device draft list unavailable", cause instanceof Error ? cause.name : "UnknownError");
    }
  }, [draftApi]);

  const checkpoint = useCallback((current: WorkingBoard): Promise<boolean> => {
    if (!draftApi) return Promise.resolve(false);
    if (current.cacheFlight) return current.cacheFlight;
    async function storeLatest(api: WhiteboardDraftApi) {
      while (current.draft && !current.deleting) {
        const draft = current.draft;
        const baseRevision = current.saved.revision;
        if (current.cached?.revision === draft.revision && current.cached.baseRevision === baseRevision) return true;
        try {
          const value = encodeDeviceDraft({
            draftId: current.draftId, boardId: current.saved.id, name: current.name,
            baseRevision, revision: draft.revision,
          }, draft.data);
          const reply = await api.request({ action: "put", draft: value }) as { ok?: boolean };
          if (reply?.ok !== true) return false;
          current.cached = { revision: draft.revision, baseRevision };
        } catch (cause) {
          console.warn("[whiteboard] device draft unavailable", cause instanceof Error ? cause.name : "UnknownError");
          return false;
        }
      }
      return !current.draft;
    }
    current.cacheFlight = storeLatest(draftApi).finally(() => { current.cacheFlight = null; });
    return current.cacheFlight;
  }, [draftApi]);

  const removeCheckpoint = useCallback(async (current: WorkingBoard, revision: string) => {
    if (!draftApi) return;
    try {
      if (current.cacheFlight) await current.cacheFlight;
      await draftApi.request({ action: "remove", draftId: current.draftId, revision });
      if (current.cached?.revision === revision) current.cached = null;
      if (current.restoredFrom) {
        const origin = current.restoredFrom;
        await draftApi.request({ action: "remove", draftId: origin.draftId, revision: origin.revision });
        current.restoredFrom = null;
      }
      void refreshDeviceDrafts();
    } catch (cause) {
      console.warn("[whiteboard] saved draft cleanup unavailable", cause instanceof Error ? cause.name : "UnknownError");
    }
  }, [draftApi, refreshDeviceDrafts]);

  const mergeStaleSave = useCallback(async (current: WorkingBoard, draft: NonNullable<WorkingBoard["draft"]>) => {
    try {
      const latest = await loadBoard(db, current.saved.id);
      if (!mounted.current || working.current !== current || current.deleting || current.draft !== draft || latest.canEdit === false) return false;
      const merged = mergeSharedBoard(current.saved, draft.data, latest);
      if (!merged) return false;
      current.saved = latest;
      current.draft = { data: merged, revision: crypto.randomUUID() };
      current.editorId = crypto.randomUUID();
      current.fingerprint = null;
      setBoard(editorSession({ ...latest, initialData: {
        ...latest.initialData, elements: merged.elements, files: merged.files,
        appState: { ...latest.initialData.appState, viewBackgroundColor: merged.background },
      } }, current.editorId));
      return true;
    } catch (cause: unknown) {
      console.warn("[whiteboard] could not open latest revision", cause instanceof Error ? cause.name : "UnknownError");
      return false;
    }
  }, [db]);

  const flush = useCallback((): Promise<boolean> => {
    clearTimer();
    const current = working.current;
    if (!current || current.deleting) return Promise.resolve(true);
    if (current.flight) return current.flight;

    const drain = async () => {
      let attemptedMerge = false;
      while (current.draft && !current.deleting && working.current === current) {
        const draft = current.draft;
        if (mounted.current) setStatus("saving");
        try {
          if (draftApi) await checkpoint(current);
          if (current.deleting || working.current !== current) return false;
          const saved = await saveBoard(db, current.saved, draft.data, { revision: draft.revision });
          current.saved = saved;
          if (current.draft === draft) current.draft = null;
          void removeCheckpoint(current, draft.revision);
          if (mounted.current && working.current === current) {
            setStatus(current.draft ? "pending" : "saved");
            setError(null);
            setConflict(false);
            setBoards((items) => {
              const updated = items.find(({ id }) => id === saved.id);
              if (!updated) return items;
              return [{ ...updated, updatedAt: Date.now() }, ...items.filter(({ id }) => id !== saved.id)];
            });
          }
        } catch (cause: unknown) {
          if (shared && !attemptedMerge && cause instanceof BoardSaveError && cause.reason === "conflict") {
            attemptedMerge = true;
            if (await mergeStaleSave(current, draft)) continue;
          }
          if (mounted.current && working.current === current) {
            const cached = Boolean(current.cached && current.cached.revision === current.draft?.revision);
            setStatus(cached ? "local" : "error");
            if (cached) void refreshDeviceDrafts();
            setConflict(cause instanceof BoardSaveError && cause.reason === "conflict");
            showError(cause, cause instanceof BoardSaveError ? cause.message : "Could not save this board. Your edits are still here.");
          }
          return false;
        }
      }
      return !current.deleting && working.current === current;
    };

    current.flight = drain().finally(() => {
      current.flight = null;
      if (working.current === current && !current.draft) sharedRefreshAfterSave.current?.();
    });
    return current.flight;
  }, [checkpoint, clearTimer, db, draftApi, mergeStaleSave, refreshDeviceDrafts, removeCheckpoint, shared, showError]);

  const scheduleSave = useCallback(() => {
    clearTimer();
    timer.current = setTimeout(() => { void flush(); }, AUTOSAVE_MS);
  }, [clearTimer, flush]);

  const change = useCallback((id: string, fingerprint: string, draft: BoardDraft, editorId?: string) => {
    const current = working.current;
    if (!current || current.saved.id !== id || current.saved.canEdit === false || current.fingerprint === fingerprint) return;
    if (editorId && editorId !== current.editorId) return;
    if (current.fingerprint === null) {
      current.fingerprint = fingerprint;
      return;
    }
    current.fingerprint = fingerprint;
    current.draft = { data: draft, revision: crypto.randomUUID() };
    setStatus("pending");
    if (draftApi && checkpointTimer.current === null) {
      checkpointTimer.current = setTimeout(() => {
        checkpointTimer.current = null;
        void checkpoint(current);
      }, DRAFT_CHECKPOINT_MS);
    }
    scheduleSave();
  }, [checkpoint, draftApi, scheduleSave]);

  useEffect(() => {
    mounted.current = true;
    let settled = false;
    void refreshDeviceDrafts();
    void (async () => {
      try {
        const entries = await refresh();
        if (settled || !entries[0]) return;
        const selected = await loadBoard(db, entries[0].id);
        if (!settled) activate(selected, entries[0].name);
      } catch (cause) {
        if (!settled) showError(cause, "Could not open your Whiteboard boards.");
      } finally {
        if (!settled) setBusy(false);
      }
    })();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    const onOnline = () => {
      if (working.current?.draft) void flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => {
      settled = true;
      mounted.current = false;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      if (checkpointTimer.current !== null) clearTimeout(checkpointTimer.current);
      checkpointTimer.current = null;
      void flush();
    };
  }, [activate, db, flush, refresh, refreshDeviceDrafts, showError]);

  useEffect(() => {
    if (!shared) return;
    let active = true;
    let updating = false;
    let queued = false;
    let unavailable = false;
    async function reload() {
      if (!active) return;
      if (updating) { queued = true; return; }
      const current = working.current;
      if (!current) return;
      if (current.draft || current.flight) { queued = true; return; }
      queued = false;
      const saved = current.saved;
      const unchanged = () => active && working.current === current && current.saved === saved && !current.draft && !current.flight;
      updating = true;
      try {
        const next = await loadBoard(db, current.saved.id);
        if (unchanged() && (unavailable || next.revision !== current.saved.revision || next.canEdit !== current.saved.canEdit)) {
          unavailable = false;
          activate(next, current.name);
        }
      } catch (cause: unknown) {
        if (unchanged()) {
          unavailable = true;
          setBoard(null);
          showError(cause, "Shared Whiteboard access is unavailable.");
        }
      } finally {
        updating = false;
        if (active && working.current === current && !unchanged()) queued = true;
        if (queued) void reload();
      }
    }
    const unsubscribe = db.onChange("scenes", () => { void reload(); });
    sharedRefreshAfterSave.current = () => { if (queued) void reload(); };
    return () => { active = false; sharedRefreshAfterSave.current = null; unsubscribe(); };
  }, [activate, db, shared, showError]);

  const run = useCallback(async (action: () => Promise<void>, message: string, saveFirst = true) => {
    if (operation.current) return false;
    operation.current = true;
    setBusy(true);
    try {
      if (saveFirst && !await flush()) return false;
      await action();
      return true;
    } catch (cause) {
      showError(cause, message);
      return false;
    } finally {
      operation.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [flush, showError]);

  function open(id: string) {
    if (working.current?.saved.id === id) return;
    void run(async () => activate(await loadBoard(db, id), boards.find((item) => item.id === id)?.name), "Could not open that board.");
  }

  function reloadShared() {
    const current = working.current;
    if (!shared || !current) return Promise.resolve(false);
    return run(async () => {
      clearTimer();
      await current.flight;
      const latest = await loadBoard(db, current.saved.id);
      activate(latest, current.name);
    }, "Could not reload the shared board. Your edits are still here.", false);
  }

  async function addBoard(name: string, draft?: BoardDraft) {
    if (draft) {
      const session: BoardSession = {
        id: crypto.randomUUID(), revision: null, persistedAssets: new Set(),
        initialData: {
          elements: draft.elements, files: draft.files, scrollToContent: true,
          appState: { viewBackgroundColor: draft.background },
        },
      };
      activate(await saveBoard(db, session, draft, { createName: name }), name);
    } else {
      const created = await db.insert("scenes", { name, doc: newDocument() });
      if (!created?.id) throw new Error("Board was not created");
      activate(await loadBoard(db, created.id), name);
    }
    await refresh();
  }

  function create() {
    const usedNames = new Set(boards.map(({ name }) => name));
    let name = "Untitled board";
    for (let index = 2; usedNames.has(name); index++) name = `Untitled board ${index}`;
    void run(() => addBoard(name), "Could not create a board.");
  }

  function recoverCopy() {
    const current = working.current;
    const draft = current?.draft;
    if (!draft || !current) return;
    void run(async () => {
      await addBoard(normalizeBoardName(`${current.name} (recovered)`), draft.data);
      await removeCheckpoint(current, draft.revision);
    }, "Could not save a recovered copy. Your edits are still here.", false);
  }

  function restoreDeviceDraft(draftId: string) {
    if (!draftApi) return;
    void run(async () => {
      const current = working.current;
      if (current?.draft && !await checkpoint(current)) throw new Error("The current draft could not be stored");
      const { record, session, draft } = await readDeviceDraft(draftApi, draftId);
      activate(session, record.name);
      const restored = working.current;
      if (!restored) return;
      restored.draft = { data: draft, revision: record.revision };
      restored.restoredFrom = record;
      setStatus("local");
    }, "Could not open that draft. Your current edits are still here.", false);
  }

  function discardDeviceDraft(draft: WhiteboardDraftHeader) {
    if (!draftApi) return Promise.resolve(false);
    return run(async () => {
      await draftApi.request({ action: "remove", draftId: draft.draftId, revision: draft.revision });
      await refreshDeviceDrafts();
    }, "Could not remove that draft.", false);
  }

  function importBoard(name: string, draft: BoardDraft) {
    void run(() => addBoard(normalizeBoardName(name), draft), "Could not import the board. Check its images and size.");
  }

  function rename(id: string, value: string) {
    const name = normalizeBoardName(value);
    return run(async () => {
      const result = await db.update("scenes", id, { name });
      if (!result?.ok) throw new Error("Board was not renamed");
      if (working.current?.saved.id === id) {
        working.current.name = name;
        setBoardName(name);
      }
      setBoards((items) => items.map((entry) => entry.id === id ? { ...entry, name } : entry));
      setError(null);
    }, "Could not rename the board.", false);
  }

  function remove(id: string) {
    return run(async () => {
      const current = working.current?.saved.id === id ? working.current : null;
      const interrupted = current && (timer.current !== null || current.flight !== null);
      if (current) {
        clearTimer();
        if (checkpointTimer.current !== null) clearTimeout(checkpointTimer.current);
        checkpointTimer.current = null;
        current.deleting = true;
      }
      try {
        // The explicit delete confirm authorizes discarding pending edits after
        // the server accepts the deletion. An already sent write settles first.
        await current?.flight;
        const result = await db.delete("scenes", id);
        if (!result?.ok) throw new Error("Board was not deleted");
        if (current && working.current === current) {
          activate(null);
          if (current.cacheFlight) await current.cacheFlight;
          const revision = current.cached?.revision ?? current.draft?.revision;
          if (revision) void removeCheckpoint(current, revision);
        }
      } finally {
        if (current) {
          current.deleting = false;
          if (interrupted && current.draft && working.current === current) scheduleSave();
        }
      }
      try {
        const remaining = await refresh();
        if (!working.current && remaining[0]) activate(await loadBoard(db, remaining[0].id), remaining[0].name);
      } catch (cause) {
        showError(cause, "Board deleted. Could not refresh your boards.");
      }
    }, "Could not delete the board.", false);
  }

  function loadMore() {
    void run(async () => { await refresh(boards.length); }, "Could not load more boards.", false);
  }

  return {
    reloadShared,
    board, boards, busy, error, status, conflict, hasMore, open, create, rename, remove,
    loadMore, recoverCopy, importBoard, change, retry: flush, reportError: setError,
    boardName, deviceDrafts, restoreDeviceDraft, discardDeviceDraft,
  };
}

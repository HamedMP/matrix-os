import { useCallback, useEffect, useRef, useState } from "react";
import { BoardSaveError, listBoards, loadBoard, newDocument, saveBoard, type BoardDraft, type BoardSession } from "./board-data";
import { normalizeBoardName, type BoardMeta } from "./whiteboard-model";

type Database = NonNullable<NonNullable<Window["MatrixOS"]>["db"]>;
type SaveStatus = "idle" | "pending" | "saving" | "saved" | "error";
type WorkingBoard = {
  saved: BoardSession;
  fingerprint: string | null;
  draft: { data: BoardDraft; revision: string } | null;
  flight: Promise<boolean> | null;
  deleting: boolean;
};

const AUTOSAVE_MS = 650;

export function useBoardWorkspace(db: Database) {
  const [boards, setBoards] = useState<BoardMeta[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [board, setBoard] = useState<BoardSession | null>(null);
  const [busy, setBusy] = useState(true);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const operation = useRef(false);
  const mounted = useRef(false);
  const working = useRef<WorkingBoard | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listGeneration = useRef(0);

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

  const activate = useCallback((next: BoardSession | null) => {
    working.current = next ? { saved: next, draft: null, flight: null, fingerprint: null, deleting: false } : null;
    setBoard(next);
    setStatus("idle");
    setConflict(false);
    setError(null);
  }, []);

  const flush = useCallback((): Promise<boolean> => {
    clearTimer();
    const current = working.current;
    if (!current || current.deleting) return Promise.resolve(true);
    if (current.flight) return current.flight;

    const drain = async () => {
      while (current.draft && !current.deleting && working.current === current) {
        const draft = current.draft;
        if (mounted.current) setStatus("saving");
        try {
          const saved = await saveBoard(db, current.saved, draft.data, { revision: draft.revision });
          current.saved = saved;
          if (current.draft === draft) current.draft = null;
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
          if (mounted.current && working.current === current) {
            setStatus("error");
            setConflict(cause instanceof BoardSaveError && cause.reason === "conflict");
            showError(cause, cause instanceof BoardSaveError ? cause.message : "Could not save this board. Your edits are still here.");
          }
          return false;
        }
      }
      return !current.deleting && working.current === current;
    };

    current.flight = drain().finally(() => { current.flight = null; });
    return current.flight;
  }, [clearTimer, db, showError]);

  const scheduleSave = useCallback(() => {
    clearTimer();
    timer.current = setTimeout(() => { void flush(); }, AUTOSAVE_MS);
  }, [clearTimer, flush]);

  const change = useCallback((id: string, fingerprint: string, draft: BoardDraft) => {
    const current = working.current;
    if (!current || current.saved.id !== id || current.fingerprint === fingerprint) return;
    if (current.fingerprint === null) {
      current.fingerprint = fingerprint;
      return;
    }
    current.fingerprint = fingerprint;
    current.draft = { data: draft, revision: crypto.randomUUID() };
    setStatus("pending");
    scheduleSave();
  }, [scheduleSave]);

  useEffect(() => {
    mounted.current = true;
    let settled = false;
    void (async () => {
      try {
        const entries = await refresh();
        if (settled || !entries[0]) return;
        const selected = await loadBoard(db, entries[0].id);
        if (!settled) activate(selected);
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
      void flush();
    };
  }, [activate, db, flush, refresh, showError]);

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
    void run(async () => activate(await loadBoard(db, id)), "Could not open that board.");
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
      activate(await saveBoard(db, session, draft, { createName: name }));
    } else {
      const created = await db.insert("scenes", { name, doc: newDocument() });
      if (!created?.id) throw new Error("Board was not created");
      activate(await loadBoard(db, created.id));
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
    const draft = working.current?.draft;
    if (!draft) return;
    const name = boards.find(({ id }) => id === working.current?.saved.id)?.name ?? "Board";
    void run(() => addBoard(normalizeBoardName(`${name} (recovered)`), draft.data), "Could not save a recovered copy. Your edits are still here.", false);
  }

  function importBoard(name: string, draft: BoardDraft) {
    void run(() => addBoard(normalizeBoardName(name), draft), "Could not import the board. Check its images and size.");
  }

  function rename(id: string, value: string) {
    const name = normalizeBoardName(value);
    return run(async () => {
      const result = await db.update("scenes", id, { name });
      if (!result?.ok) throw new Error("Board was not renamed");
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
        current.deleting = true;
      }
      try {
        // An explicit delete may discard pending edits. Let an already sent
        // write settle before deleting, and keep the draft if deletion fails.
        await current?.flight;
        const result = await db.delete("scenes", id);
        if (!result?.ok) throw new Error("Board was not deleted");
        if (current && working.current === current) activate(null);
      } finally {
        if (current) {
          current.deleting = false;
          if (interrupted && current.draft && working.current === current) scheduleSave();
        }
      }
      try {
        const remaining = await refresh();
        if (!working.current && remaining[0]) activate(await loadBoard(db, remaining[0].id));
      } catch (cause) {
        showError(cause, "Board deleted. Could not refresh your boards.");
      }
    }, "Could not delete the board.", false);
  }

  function loadMore() {
    void run(async () => { await refresh(boards.length); }, "Could not load more boards.", false);
  }

  return {
    board, boards, busy, error, status, conflict, hasMore, open, create, rename, remove,
    loadMore, recoverCopy, importBoard, change, retry: flush, reportError: setError,
  };
}

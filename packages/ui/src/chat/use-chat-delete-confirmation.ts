"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

type Target = { id: string; title: string };
type Request<T> = {
  owner: object;
  target: T;
  remove: (target: T) => Promise<boolean>;
  onDeleted?: (target: T) => void;
};
const DELETE_FAILED = "The Chat could not be deleted. Try again.";

/** A confirmation and its completion belong to the connection generation that opened it. */
export function useChatDeleteConfirmation<T extends Target>({ authority, remove, onDeleted }: {
  authority: unknown;
  remove?: (target: T) => Promise<boolean>;
  onDeleted?: (target: T) => void;
}) {
  // Returning to the same authority after a switch still creates a new generation.
  const owner = useMemo(() => ({ authority }), [authority]);
  const mountedOwner = useRef<object | null>(null);
  const activeRequest = useRef<Request<T> | null>(null);
  const busyRequest = useRef<Request<T> | null>(null);
  const [state, setState] = useState<{ request: Request<T>; deleting: boolean; error: string | null } | null>(null);
  useLayoutEffect(() => {
    mountedOwner.current = owner;
    return () => { if (mountedOwner.current === owner) mountedOwner.current = null; };
  }, [owner]);
  const open = useCallback((target: T) => {
    if (!remove || mountedOwner.current !== owner) return;
    const request = { owner, target, remove, onDeleted };
    activeRequest.current = request;
    setState({ request, deleting: false, error: null });
  }, [owner, remove, onDeleted]);
  const current = state?.request.owner === owner ? state : null;
  const close = () => {
    if (!current || current.deleting) return;
    if (activeRequest.current === current.request) activeRequest.current = null;
    setState((previous) => previous?.request === current.request ? null : previous);
  };
  const confirm = () => {
    const request = current?.request;
    if (!request || mountedOwner.current !== request.owner || busyRequest.current === request) return;
    const isCurrent = () => mountedOwner.current === request.owner && activeRequest.current === request;
    busyRequest.current = request;
    setState({ request, deleting: true, error: null });
    void (async () => {
      try {
        const deleted = await request.remove(request.target);
        if (!isCurrent()) return;
        if (deleted) {
          request.onDeleted?.(request.target);
          activeRequest.current = null;
          setState(null);
        } else setState({ request, deleting: false, error: DELETE_FAILED });
      } catch (failure: unknown) {
        console.warn("[chat] Delete failed:", failure instanceof Error ? failure.name : "UnknownError");
        if (isCurrent()) setState({ request, deleting: false, error: DELETE_FAILED });
      } finally {
        if (busyRequest.current === request) busyRequest.current = null;
      }
    })();
  };
  return {
    open: remove ? open : undefined,
    dialog: { target: current?.request.target ?? null, deleting: current?.deleting ?? false,
      error: current?.error ?? null, onCancel: close, onConfirm: confirm },
  };
}

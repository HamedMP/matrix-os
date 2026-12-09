/**
 * The Continue cell of one open workbook (spec 2788 HOME-3): reports the
 * active cell when the owner leaves the workbook (another one opens, Home,
 * the window closes or is hidden), and carries out a Resume from the home.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MatrixOSOfficeHome } from "../../../_shared/matrix-os";
import type { SheetGridController } from "../grid";
import { isOfficeError } from "../session/engine";
import type { SheetSession } from "../session/session";
import { type CellAnchor, type ResumeRequest, cellAnchor, resumeTarget } from "./home-anchor";
import { logFailure } from "./bridge";

export type LeaveReport = (left: { path: string; anchor: CellAnchor }) => void;

/** Home reports still in flight, per workbook path; only a handful are ever outstanding. */
export interface PendingReports {
  track(path: string, sent: Promise<unknown>): void;
  /** Runs `send` once that workbook's reports in flight have settled (succeeded or failed). */
  after(path: string, send: () => void): void;
}

const PENDING_REPORTS_MAX = 16;

export function createPendingReports(): PendingReports {
  const pending = new Map<string, Promise<unknown>>();
  return {
    track(path, sent) {
      pending.delete(path);
      pending.set(path, sent);
      while (pending.size > PENDING_REPORTS_MAX) pending.delete(pending.keys().next().value!);
      const clear = () => { if (pending.get(path) === sent) pending.delete(path); };
      sent.then(clear, clear);
    },
    after(path, send) {
      const before = pending.get(path);
      if (before === undefined) send();
      else before.then(send, send);
    },
  };
}

/**
 * Writes where the owner left a workbook to the office home (given only with
 * the home on). `refreshKey` is bumped when a write settles, so a home already
 * showing reads the new Continue cell. The anchor waits for that workbook's open
 * report: sent first, it would find no row on a first open (Codex r10).
 */
export function useLeaveRecorder(officeHome: Pick<MatrixOSOfficeHome, "touch"> | undefined, reports: PendingReports): { onLeave: LeaveReport | undefined; refreshKey: number } {
  const [refreshKey, setRefreshKey] = useState(0);
  const onLeave = useMemo<LeaveReport | undefined>(() => officeHome && ((left) => {
    // Only the anchor: leaving a workbook must not move it above the one being opened.
    reports.after(left.path, () => officeHome.touch({ path: left.path, anchor: left.anchor, intent: "anchor" }).then(
      () => setRefreshKey((value) => value + 1),
      (error: unknown) => logFailure("could not record where you left off", error),
    ));
  }), [officeHome, reports]);
  return { onLeave, refreshKey };
}

function sheetName(session: SheetSession, sheet: string): string | null {
  try {
    return session.sheet(sheet).name;
  } catch (error: unknown) {
    // The sheet was removed since the selection was read: nothing to report.
    if (isOfficeError(error)) return null;
    throw error;
  }
}

export function useContinueCell(session: SheetSession, controller: SheetGridController, onLeave: LeaveReport | undefined, resume: ResumeRequest | null, openAssistant: () => void): void {
  const report = useRef(onLeave);
  useEffect(() => { report.current = onLeave; }, [onLeave]);
  // The last cell reported, so the window hiding and then closing reports it once.
  const reported = useRef<string | null>(null);

  /** Reports the cell the owner is on now; read at call time, so a quick switch never loses the latest move. */
  const flush = useCallback(() => {
    const leave = report.current;
    const path = session.getState().path;
    if (leave === undefined || path === null) return;
    const selection = controller.getSelection();
    const name = sheetName(session, selection.sheet);
    const anchor = name === null ? null : cellAnchor(name, selection.active);
    if (anchor === null) return;
    const key = `${path}\n${anchor.sheet}\n${anchor.ref}`;
    if (reported.current === key) return;
    reported.current = key;
    try {
      leave({ path, anchor });
    } catch (error: unknown) {
      logFailure("could not record where you left off", error);
    }
  }, [session, controller]);

  // This workbook is replaced (another opens, Home) or the window goes away: the component unmounts.
  useEffect(() => () => flush(), [flush]);
  useEffect(() => {
    const onHide = () => flush();
    const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
    // Moving again after the window came back is a new place to report.
    const onSelection = () => { reported.current = null; };
    const stopSelection = controller.onSelectionChange(onSelection);
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopSelection();
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [flush, controller]);

  const resumed = useRef<ResumeRequest | null>(null);
  useEffect(() => {
    if (resume === null || resumed.current === resume) return;
    resumed.current = resume;
    const target = resumeTarget(session.sheets(), resume);
    if (target !== null) controller.select(target.address, target.sheet);
    if (resume.assistant) openAssistant();
    else controller.focus();
  }, [resume, session, controller, openAssistant]);
}

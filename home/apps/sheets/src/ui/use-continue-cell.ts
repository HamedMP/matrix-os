/**
 * The Continue cell of one open workbook (spec 2788 HOME-3): reports the
 * active cell when the owner leaves the workbook (another one opens, Home,
 * the window closes or is hidden), and carries out a Resume from the home.
 */
import { useCallback, useEffect, useRef } from "react";
import type { SheetGridController } from "../grid";
import { isOfficeError } from "../session/engine";
import type { SheetSession } from "../session/session";
import { type CellAnchor, type ResumeRequest, cellAnchor, resumeTarget } from "./home-anchor";
import { logFailure } from "./bridge";

export type LeaveReport = (left: { path: string; anchor: CellAnchor }) => void;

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

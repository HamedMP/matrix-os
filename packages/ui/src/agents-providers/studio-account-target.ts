import { useCallback } from "react";

/** An account card advertises the same action the owner can operate in its disclosure. */
export type StudioAccountTarget = { label: string; element: HTMLElement };
export type ReportAccountTarget = (target: StudioAccountTarget | null) => void;

export function useAccountTarget(label: string, report?: ReportAccountTarget) {
  const ref = useCallback((element: HTMLElement | null) => {
    report?.(element ? {label, element} : null);
  }, [label, report]);
  return report ? ref : undefined;
}

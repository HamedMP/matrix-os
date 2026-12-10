import { createContext, useContext, useEffect, useRef } from "react";

/** A page's open sub-view (Figma 93.7 'Settings / Harnesses'): its breadcrumb label and how to leave it. */
export interface SettingsSubpage {
  label: string;
  onBack(): void;
}

/** Set by the Settings frame (SettingsPageArea); null outside it, where a page keeps its own back control. */
export const SettingsSubpageContext = createContext<((subpage: SettingsSubpage | null) => void) | null>(null);

/** True inside the Settings frame, where the breadcrumb names a sub-view and is the way back. */
export function useInSettingsFrame(): boolean {
  return useContext(SettingsSubpageContext) !== null;
}

/**
 * Names the page's open sub-view in the frame's breadcrumb (null when none is open). The breadcrumb's back calls the
 * latest onBack; leaving the page clears it.
 */
export function useSettingsSubpage(subpage: SettingsSubpage | null): void {
  const set = useContext(SettingsSubpageContext);
  const back = useRef(subpage?.onBack);
  back.current = subpage?.onBack;
  const label = subpage?.label ?? null;
  useEffect(() => {
    if (!set) return;
    set(label === null ? null : { label, onBack: () => back.current?.() });
  }, [set, label]);
  useEffect(() => () => { set?.(null); }, [set]);
}

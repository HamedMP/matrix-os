import { useState } from "react";
import { useFirstRun } from "./first-run-store";

/** Owns terminal selection across Welcome, the SSH dialog and signed-out Studio. */
export function useSignedOutTerminalTabs() {
  const [tabs, setTabs] = useState<{ openIds: string[]; activeId: string | null }>({ openIds: [], activeId: null });
  const observe = useFirstRun((s) => s.observe);
  const openTerminal = (id: string) => {
    setTabs((current) => ({ openIds: current.openIds.includes(id) ? current.openIds : [...current.openIds, id].slice(-50), activeId: id }));
    observe("terminal-opened");
  };
  const closeTab = (id: string) => setTabs((current) => {
    const openIds = current.openIds.filter((openId) => openId !== id);
    return { openIds, activeId: current.activeId === id ? openIds.at(-1) ?? null : current.activeId };
  });
  const setActiveId = (id: string | null) => setTabs((current) => ({ ...current, activeId: id }));
  return { ...tabs, openTerminal, closeTab, setActiveId };
}

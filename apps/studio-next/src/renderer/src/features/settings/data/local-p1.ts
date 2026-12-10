import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * LOCAL ONLY (backend gap, listed in studio-v2-swarm/requests/studio-next-gaps.md under settings-p1):
 * Phase 1 settings that no gateway route stores yet. They work on this device so every control does
 * something, and move to the owner's record when the route lands:
 *   notifyMentions, quietHours, desktopBanners -> NotificationPreferences has no mentions/quiet-hours/per-device fields here
 *   hiddenTaskSources                         -> needs a task-sources visibility route (tasks.sources.set)
 *   gitSignCommits, gitDefaultBranch          -> needs a git config route on the computer (identity, signing, init.defaultBranch)
 *   workerDepth, autoCloseWorkers, coordinatorsApprove, watchesOff -> needs orchestration settings + conductor watches routes
 *   talkShortcut, dictationShortcut           -> VoicePreferences has no shortcut fields (global hotkeys live in Electron main)
 */
export interface LocalP1 {
  notifyMentions: boolean;
  quietHours: string;
  desktopBanners: boolean;
  hiddenTaskSources: Record<string, boolean>;
  gitSignCommits: boolean;
  gitDefaultBranch: string;
  workerDepth: string;
  autoCloseWorkers: boolean;
  coordinatorsApprove: boolean;
  watchesOff: Record<string, boolean>;
  talkShortcut: string;
  dictationShortcut: string;
  set<K extends Exclude<keyof LocalP1, "set">>(key: K, value: LocalP1[K]): void;
}

export const useLocalP1 = create<LocalP1>()(persist((set) => ({
  notifyMentions: false,
  quietHours: "off",
  desktopBanners: true,
  hiddenTaskSources: {},
  gitSignCommits: false,
  gitDefaultBranch: "main",
  workerDepth: "4",
  autoCloseWorkers: true,
  coordinatorsApprove: false,
  watchesOff: { "ci-fail": true },
  talkShortcut: "mod+shift+space",
  dictationShortcut: "mod+e",
  set: (key, value) => set({ [key]: value } as Partial<LocalP1>),
}), { name: "studio-next.settings.p1", version: 1 }));

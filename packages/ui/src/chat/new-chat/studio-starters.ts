import type { ReactNode } from "react";

/** 3b.2 starters for Studio v2: three short, task-shaped prompts. */
export const STUDIO_NEW_CHAT_STARTERS = ["Fix failing tests", "Explain this repo", "Review my last PR"] as const;

/** Studio v2 new-chat options (spec 2783 R20, frame 3b.2). Absent keeps the shipped screen. */
export interface ChatNewChatStudio {
  projectName?: string;
  onStartWithoutProject?(): void;
  /** The context row under the composer (project · branch · computer · permission). */
  contextRow?: ReactNode;
}

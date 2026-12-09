import { BookOpen, GitBranch, ListChecks, Mic, Monitor, Sparkles } from "lucide-react";

/** 78.35 copy, verbatim. One CTA each. */
export const EMPTY_TILES = {
  interviews: { eyebrow: "Interviews", icon: Mic, title: "No interviews yet", body: "Plan one and Tully will run it with each person.", cta: "New interview" },
  responses: { eyebrow: "Responses", icon: ListChecks, title: "No answers yet", body: "Share the link or send invites. Answers show up here.", cta: "Send invites" },
  captures: { eyebrow: "Captures", icon: Monitor, title: "Nothing captured", body: "Ask someone to record one real task. It takes a few minutes.", cta: "Request a capture" },
  processes: { eyebrow: "Process map", icon: GitBranch, title: "No map yet", body: "Maps appear after 3 interviews or one capture.", cta: "See what is needed" },
  ideas: { eyebrow: "Ideas", icon: Sparkles, title: "No ideas yet", body: "Ideas come from findings. Add your own any time.", cta: "Add an idea" },
  sops: { eyebrow: "SOPs", icon: BookOpen, title: "No SOPs yet", body: "Quill writes them from captures, or record a task now.", cta: "Record a task" },
} as const;

export type EmptyTileKind = keyof typeof EMPTY_TILES;

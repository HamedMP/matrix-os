import { CalendarDays, Code2, Globe, Search } from "lucide-react";
import type { LucideIcon } from "lucide-react";

/** The four quick starts in Figma 18.4 (3081:32930). */
export const MATRIX_AGENT_QUICK_STARTS: ReadonlyArray<{ id: string; label: string; prompt: string; icon: LucideIcon; tone: string }> = [
  { id: "research", label: "Research anything", prompt: "Research ", icon: Search, tone: "#EDF4F8" },
  { id: "plan-week", label: "Plan my week", prompt: "Plan my week", icon: CalendarDays, tone: "#FCF5E8" },
  { id: "website", label: "Build a website", prompt: "Build a website for ", icon: Globe, tone: "#EEF7F2" },
  { id: "code", label: "Work on my code", prompt: "Work on my code: ", icon: Code2, tone: "#FAF9F7" },
];

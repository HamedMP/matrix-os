import { Brain, FileText, Search, Sparkles } from "lucide-react";
import { defineFeature } from "@/platform/feature";
import { notify } from "@/platform/notifications";
import { KIND, openAsk, openNote, showBrainHome } from "./actions";
import { brainApi } from "./api";
import { AskSurface } from "./AskSurface";
import { BrainHome } from "./Home";
import { localDate } from "./markdown";
import { NewNoteDialog, useNewNote } from "./NewNoteDialog";
import { NoteSurface } from "./NoteSurface";
import { SearchSurface } from "./SearchSurface";
import { BrainSidebar } from "./Sidebar";

/**
 * Brain (Figma 74 · A1 vault/editor/backlinks, A5 Ask, A6 Search): the owner's Markdown vault at
 * ~/brain on the computer. Notes, Ask and Search open as tabs. Data: gateway `/api/brain`.
 */
export default defineFeature({
  id: "brain",
  rail: { label: "Brain", icon: Brain, order: 50 },
  sidebar: BrainSidebar,
  home: BrainHome,
  surfaces: {
    [KIND.home]: { icon: Brain, component: BrainHome },
    [KIND.note]: { icon: FileText, component: NoteSurface },
    [KIND.ask]: { icon: Sparkles, component: AskSurface },
    [KIND.search]: { icon: Search, component: SearchSurface },
  },
  commands: [
    { id: "brain.open", title: "Brain", group: "Go to", run: (ctx) => showBrainHome(ctx) },
    { id: "brain.ask", title: "Ask your brain", group: "Brain", run: (ctx) => { ctx.setRail("brain"); openAsk(ctx); } },
    { id: "brain.new-note", title: "New note", group: "Brain", run: (ctx) => { ctx.setRail("brain"); useNewNote.getState().show("Inbox"); } },
    {
      id: "brain.today",
      title: "Today’s note",
      group: "Brain",
      run: async (ctx) => {
        ctx.setRail("brain");
        try {
          openNote(ctx, (await brainApi.daily(localDate())).path);
        } catch (error: unknown) {
          console.warn("[brain] today failed", error instanceof Error ? error.message : "unknown");
          notify({ id: "brain-today", tone: "error", title: "Today’s note didn’t open" });
        }
      },
    },
  ],
  overlays: [NewNoteDialog],
});

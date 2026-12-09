import { CalendarClock } from "lucide-react";
import { defineFeature, type ShellContext } from "@/platform/feature";
import { useSchedulesUi, type SchedulesView } from "./data";
import { SchedulesPage } from "./SchedulesPage";

const open = (view: SchedulesView) => (ctx: ShellContext) => {
  useSchedulesUi.getState().setView(view);
  ctx.setRail("schedules");
};

/**
 * Schedules (3e.1-3e.4) as a full page from the rail. Navigation commands for the sidebar and palette:
 * `schedules.open`, `schedules.runs`, `schedules.new`. Tasks (3e.5) is its own destination (features/tasks).
 */
export default defineFeature({
  id: "schedules",
  rail: { label: "Schedules", icon: CalendarClock, order: 60 },
  home: SchedulesPage,
  takeover: true,
  commands: [
    { id: "schedules.open", title: "Schedules", group: "Go to", run: open("schedules") },
    { id: "schedules.runs", title: "Schedules · Runs", group: "Go to", run: open("runs") },
    { id: "schedules.new", title: "New schedule…", group: "Schedules", run: (ctx) => { open("schedules")(ctx); useSchedulesUi.getState().openDraft(); } },
  ],
  newTab: [
    { id: "schedules.new-tab", label: "Schedule…", icon: CalendarClock, order: 80, run: (ctx, computer) => { open("schedules")(ctx); useSchedulesUi.getState().openDraft({ name: "", message: "", slot: computer }); } },
  ],
});

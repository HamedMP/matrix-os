import { Bot, ChartColumn, Inbox, LayoutGrid, Users } from "lucide-react";
import { defineFeature } from "@/platform/feature";
import { KIND, openAnalytics, openBoard, openInbox, showOverview } from "./actions";
import { OrgAnalytics } from "./Analytics";
import { TeamBoard } from "./Board";
import { EmployeeProfile } from "./EmployeeProfile";
import { ActivityInbox } from "./Inbox";
import { TeamOverview } from "./Overview";
import { TeamSidebar } from "./Sidebar";

/**
 * Team (J8, Figma 15.x, 5.7, 33.1, L6.2) and the Activity inbox (34.4).
 * Overview is the home; Board, Analytics, AI employee profiles and the inbox open as tabs.
 */
export default defineFeature({
  id: "team",
  rail: { label: "Team", icon: Users, order: 30 },
  sidebar: TeamSidebar,
  home: TeamOverview,
  surfaces: {
    [KIND.overview]: { icon: Users, component: TeamOverview },
    [KIND.employee]: { icon: Bot, component: EmployeeProfile },
    [KIND.board]: { icon: LayoutGrid, component: TeamBoard },
    [KIND.analytics]: { icon: ChartColumn, component: OrgAnalytics },
    [KIND.inbox]: { icon: Inbox, component: ActivityInbox },
  },
  commands: [
    { id: "team.open", title: "Team", group: "Go to", run: (ctx) => showOverview(ctx) },
    { id: "team.board", title: "Team board", group: "Team", run: (ctx) => { ctx.setRail("team"); openBoard(ctx); } },
    { id: "team.analytics", title: "Org analytics", group: "Team", run: (ctx) => { ctx.setRail("team"); openAnalytics(ctx); } },
    { id: "activity.inbox", title: "Activity inbox", group: "Go to", run: (ctx) => openInbox(ctx) },
  ],
  newTab: [{ id: "activity-inbox", label: "Activity inbox", icon: Inbox, order: 70, run: (ctx) => openInbox(ctx) }],
});

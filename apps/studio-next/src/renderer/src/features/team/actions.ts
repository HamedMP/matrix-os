import type { ShellContext } from "@/platform/feature";
import { registry } from "@/platform/registry";
import { runCommand } from "@/shell/commands";
import { useWorkspace } from "@/platform/workspace";

/** Team tab kinds (one surface each). Stable ids keep one tab per screen. */
export const KIND = {
  overview: "team.overview",
  employee: "team.employee",
  board: "team.board",
  analytics: "team.analytics",
  inbox: "activity.inbox",
} as const;

const primarySlot = (ctx: ShellContext) => ctx.computers[0]?.slot ?? "primary";

export function openEmployee(ctx: ShellContext, employee: { id: string; name: string }): void {
  ctx.openTab({ id: `${KIND.employee}:${employee.id}`, kind: KIND.employee, title: employee.name, computer: null, params: { rabbitId: employee.id } });
}

export function openBoard(ctx: ShellContext): void {
  ctx.openTab({ id: KIND.board, kind: KIND.board, title: "Board", computer: primarySlot(ctx), params: {} });
}

export function openAnalytics(ctx: ShellContext): void {
  ctx.openTab({ id: KIND.analytics, kind: KIND.analytics, title: "Org analytics", computer: primarySlot(ctx), params: {} });
}

export function openInbox(ctx: ShellContext): void {
  ctx.openTab({ id: KIND.inbox, kind: KIND.inbox, title: "Inbox", computer: primarySlot(ctx), params: {} });
}

/** The Team overview as its own tab, so it shows over whatever tab was in front. */
export function showOverview(ctx: ShellContext): void {
  ctx.setRail("team");
  ctx.openTab({ id: KIND.overview, kind: KIND.overview, title: "Team", computer: null, params: {} });
}

/** Picking Team on the rail brings a Team tab forward unless one already is. */
export function focusOnRailEnter(ctx: ShellContext): void {
  const { tabs, activeTabId } = useWorkspace.getState();
  const active = tabs.find((tab) => tab.id === activeTabId);
  if (!active || !(active.kind.startsWith("team.") || active.kind === KIND.inbox)) showOverview(ctx);
}

/** Runs another feature's command when it exists; otherwise says plainly what is missing. */
export function runIfPresent(ctx: ShellContext, id: string, fallback: { title: string; body: string }): void {
  const command = registry.commands.find((candidate) => candidate.id === id);
  if (command) runCommand(command, ctx);
  else ctx.notify({ id: `team-${id}`, tone: "info", ...fallback });
}

export function hireEmployee(ctx: ShellContext): void {
  const command = registry.commands.find((candidate) => candidate.id === "rabbits.new");
  if (command) {
    runCommand(command, ctx);
    return;
  }
  ctx.setRail("rabbits");
  ctx.notify({ id: "team-hire", tone: "info", title: "Hire from Rabbits", body: "Hatch a rabbit, then give it a role and a work email." });
}

/** An AI employee is messaged in a chat; people have no direct-message route yet, so their cards show no Message button. */
export function messageEmployee(ctx: ShellContext): void {
  runIfPresent(ctx, "chat.new", { title: "Start a chat", body: "Chats open from the Studio sidebar." });
}

/** Teleport opens the computer the employee works on in Computers (the live remote view ships with the desktop stream). */
export function teleport(ctx: ShellContext): void {
  runIfPresent(ctx, "computers.manage", { title: "Open Computers", body: "Computers are in the Studio sidebar." });
}

import type { ShellContext } from "@/platform/feature";
import { registry } from "@/platform/registry";
import { runCommand } from "@/shell/commands";
import { useWorkspace } from "@/platform/workspace";

/** Team tab kinds (one surface each). Stable ids keep one tab per screen. */
export const KIND = {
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

/** Back to the Team overview: the home shows while no tab is active. */
export function showOverview(ctx: ShellContext): void {
  ctx.setRail("team");
  useWorkspace.setState({ activeTabId: null });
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

export function messageMember(ctx: ShellContext, name: string): void {
  ctx.notify({ id: "team-message", tone: "info", title: `Messaging ${name} isn't here yet`, body: "Team messages need the direct-message route." });
}

export function teleport(ctx: ShellContext, name: string): void {
  runIfPresent(ctx, "computers.teleport", { title: `Teleport to ${name}'s computer isn't here yet`, body: "View-only Teleport ships with the remote desktop." });
}

import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import type { ComputerInboxState } from "./inbox-model.js";
import { groupAttention, NODE_ATTENTION_ORDER, nodeGroups, type NodeAttention, type NodeGroup } from "./nodes-model.js";
import type { RunningGrouping } from "./RunningControls.js";
import type { ProjectsByComputer } from "./running-projects.js";

export const ATTENTION_LABEL: Record<NodeAttention, string> = { needs_you: "Needs you", working: "Working", failed: "Failed", done: "Done", idle: "Idle" };
type Section = { key: string; label: string; attention?: NodeAttention; groups: Array<NodeGroup & { computer: ComputerInboxState }> };

export function runningSections(computers: readonly ComputerInboxState[], grouping: RunningGrouping, projects: ProjectsByComputer | null): Section[] {
  const sections = new Map<string, Section>();
  for (const computer of computers) {
    const nodes = Object.values(computer.nodes);
    if (grouping === "Project") {
      // A child in another project belongs with that project even if its parent is on the same host.
      const buckets = new Map<string | null | undefined, AgentNode[]>();
      for (const node of nodes) {
        const id = projects?.get(computer.computerId)?.get(node.workspaceId);
        const bucket = buckets.get(id);
        if (bucket) bucket.push(node);
        else buckets.set(id, [node]);
      }
      for (const [id, members] of buckets) {
        const label = !projects ? "Loading projects…" : id === null ? "No project" : id ?? "Project unavailable";
        const key = JSON.stringify([computer.computerId, id === undefined ? "unknown" : "known", id]);
        sections.set(key, { key, label, groups: nodeGroups(members).map((group) => ({ ...group, computer })) });
      }
    } else {
      for (const group of nodeGroups(nodes)) {
        const attention = groupAttention(group);
        const key = grouping === "Status" ? attention : computer.computerId;
        const section: Section = sections.get(key) ?? (grouping === "Status"
          ? { key, label: ATTENTION_LABEL[attention], attention, groups: [] } : { key, label: computer.name, groups: [] });
        section.groups.push({ ...group, computer });
        sections.set(key, section);
      }
    }
  }
  if (grouping === "Status") {
    // Figma 3c.1 "Done today": only when every finished agent in it finished today (local time).
    const done = sections.get("done");
    const today = new Date().toDateString();
    if (done && done.groups.every(({ root }) => new Date(root.lastProgressAt).toDateString() === today)) done.label = "Done today";
    return NODE_ATTENTION_ORDER.flatMap((attention) => sections.get(attention) ?? []);
  }
  return [...sections.values()].sort((a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
}

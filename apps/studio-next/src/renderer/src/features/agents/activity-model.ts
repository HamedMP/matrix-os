/**
 * Agents › Activity (section 90, 3442:238131; 3c.3/3c.4): pure mappings from Activity inbox items
 * and wait graphs gathered from every computer to the chips, cards and detail the page draws.
 */
import { PREVENTED_WAIT_SOURCE_REF, type ActivityInboxItem, type WaitEdge } from "@matrix-os/contracts/agents-orchestration";
import type { PillTone } from "@matrix-os/studio-ui";

export type ActivityChip = "all" | "questions" | "permissions" | "stalled" | "deadlock";

type ChipItem = Pick<ActivityInboxItem, "kind" | "source" | "sourceRef">;

/** Which filter an item belongs to. Informational watchdog and prevented-wait notes sit with their kind. */
export function chipFor(item: ChipItem): Exclude<ActivityChip, "all"> | null {
  const { kind } = item;
  if (kind === "question" || kind === "decision") return "questions";
  if (kind === "approval") return "permissions";
  if (kind === "stalled") return "stalled";
  if (kind === "deadlock") return "deadlock";
  if (item.sourceRef === PREVENTED_WAIT_SOURCE_REF) return "deadlock";
  if (item.source === "watchdog") return "stalled";
  return null;
}

/** What needs the person: the info notes ride along with their chip but are not counted. */
export function needsPerson(item: ChipItem): boolean {
  return ["question", "decision", "approval", "stalled", "deadlock"].includes(item.kind);
}

export function chipCounts(items: readonly ChipItem[]): Record<ActivityChip, number> {
  const open = items.filter(needsPerson);
  const counts: Record<ActivityChip, number> = { all: open.length, questions: 0, permissions: 0, stalled: 0, deadlock: 0 };
  for (const item of open) {
    const chip = chipFor(item);
    if (chip) counts[chip] += 1;
  }
  return counts;
}

export function matchesChip(item: ChipItem, chip: ActivityChip): boolean {
  return chip === "all" || chipFor(item) === chip;
}

/** Chip label: the active chip carries its count ("Stalled · 1", "All · 0"). */
export function chipLabel(chip: ActivityChip, count: number, active: boolean): string {
  const name = { all: "All", questions: "Questions", permissions: "Permissions", stalled: "Stalled", deadlock: "Deadlock" }[chip];
  return active ? `${name} · ${count}` : name;
}

export interface ComputerReach {
  slot: string;
  label: string;
  state: "ok" | "unreachable";
  open: number;
  ms: number | null;
}

/** INB-5: "Caught up on 3 of 4 computers · build-server unreachable". Null when every computer answered. */
export function partialSummary(reach: readonly ComputerReach[]): { title: string; detail: string; missing: ComputerReach[] } | null {
  const missing = reach.filter((computer) => computer.state === "unreachable");
  if (!missing.length || !reach.length) return null;
  const answered = reach.length - missing.length;
  const names = missing.map((computer) => computer.label).join(", ");
  return {
    title: `Caught up on ${answered} of ${reach.length} computers`,
    detail: `${names} unreachable`,
    missing,
  };
}

export interface ActivityCardView {
  id: string;
  tone: "deadlock" | "stalled" | "needs-you" | "info";
  context: string;
  pill: { label: string; tone: PillTone } | null;
  title: string;
  line: string;
}

export function minutesSince(iso: string, now: Date): number {
  return Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
}

export function cardFor(item: ActivityInboxItem, computerLabel: string | null, now: Date = new Date(), space: string | null = null): ActivityCardView {
  const name = item.target.kind === "terminal" || item.target.kind === "approval" ? item.target.tabId : null;
  const context = [name, item.harness, computerLabel].filter((part): part is string => Boolean(part)).join(" · ");
  const age = minutesSince(item.createdAt, now);
  if (item.kind === "deadlock") {
    // A cycle spans agents, so it is named by where it was found, not by one pane.
    const where = [space ?? computerLabel, "wait graph"].filter(Boolean).join(" · ");
    return { id: item.id, tone: "deadlock", context: where, pill: { label: "Deadlock", tone: "failed" }, title: item.title, line: item.preview ?? `Detected ${age}m ago` };
  }
  if (item.kind === "stalled") {
    return { id: item.id, tone: "stalled", context, pill: { label: "Stalled", tone: "needs-you" }, title: item.title, line: item.preview ?? `No progress for ${age} min` };
  }
  const chip = needsPerson(item) ? chipFor(item) : null;
  return {
    id: item.id,
    tone: chip ? "needs-you" : "info",
    context,
    pill: chip ? { label: "Needs you", tone: "needs-you" } : null,
    title: item.title,
    line: item.preview ?? "",
  };
}

/** The first two-party cycle in a wait graph (LIV-4), or null. Edges are waiter -> target. */
export function findCycle(edges: readonly WaitEdge[]): WaitEdge[] | null {
  const byWaiter = new Map<string, WaitEdge[]>();
  for (const edge of edges) {
    const list = byWaiter.get(edge.waiter.id) ?? [];
    list.push(edge);
    byWaiter.set(edge.waiter.id, list);
  }
  for (const edge of edges) {
    const back = (byWaiter.get(edge.target.id) ?? []).find((candidate) => candidate.target.id === edge.waiter.id);
    if (back) return [edge, back];
  }
  return null;
}

export function leaseSeconds(edge: Pick<WaitEdge, "leaseExpiresAt">, now: Date = new Date()): number {
  return Math.max(0, Math.round((new Date(edge.leaseExpiresAt).getTime() - now.getTime()) / 1000));
}

/** "ws15-billing" -> "ws15" for button copy (Figma: "Cancel ws15's wait"). */
export function short(name: string | null): string {
  if (!name) return "the";
  return name.split("-")[0] || name;
}

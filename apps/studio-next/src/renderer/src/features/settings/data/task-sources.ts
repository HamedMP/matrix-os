import { z } from "zod/v4";
import { callOp } from "./prefs-api";

/**
 * The owner's task sources from Main (`tasks.sources.list`, spec 2797): which trackers Tasks reads
 * ("Linear · ENG", "GitHub · matrix-os"). Older gateways answer not_found; callers fall back.
 */
const TaskSourcesSchema = z.object({
  items: z.array(z.object({ id: z.string().max(128), kind: z.string().max(20), label: z.string().max(60) })).max(20),
});
export type OwnerTaskSource = z.infer<typeof TaskSourcesSchema>["items"][number];

export async function fetchTaskSources(): Promise<OwnerTaskSource[]> {
  return (await callOp("tasks.sources.list", {}, TaskSourcesSchema)).items;
}

/** Connected tracker ids from the task sources, with each one's labels ("ENG", "matrix-os"). */
export function sourceKinds(sources: readonly OwnerTaskSource[] | null): Map<string, string[]> {
  const kinds = new Map<string, string[]>();
  for (const source of sources ?? []) {
    if (source.kind === "board") continue;
    const label = source.label.replace(/^[^·]*·\s*/, "").trim();
    kinds.set(source.kind, [...(kinds.get(source.kind) ?? []), ...(label ? [label] : [])]);
  }
  return kinds;
}

/** 14.3 Task sources as rows: which trackers are connected, which steps are left, which are hidden from Tasks. */
export type TaskSourceId = "github" | "gitlab" | "linear" | "jira";

export interface TaskSourceStep { id: "connect" | "show"; title: string; description: string; done: boolean }
export interface TaskSourceRow {
  id: TaskSourceId;
  name: string;
  description: string;
  ready: boolean;
  hidden: boolean;
  steps: TaskSourceStep[];
  stepsDone: number;
}

const SOURCES: ReadonlyArray<{ id: TaskSourceId; name: string; ready: string; pending: string; connect: string }> = [
  { id: "github", name: "GitHub", ready: "Start agents from GitHub issues.", pending: "Sign in to GitHub on your Main computer.", connect: "Sign in under Git & source control." },
  { id: "gitlab", name: "GitLab", ready: "Browse GitLab issues and start workspaces from them.", pending: "Browse GitLab issues and start workspaces from them.", connect: "Sign in under Connect apps." },
  { id: "linear", name: "Linear", ready: "Start agents from Linear issues.", pending: "Connect Linear and start agents from issues.", connect: "Sign in under Connect apps." },
  { id: "jira", name: "Jira", ready: "Start agents from Jira issues.", pending: "Connect Jira Cloud or self-hosted.", connect: "Sign in under Connect apps." },
];

export function taskSourceRows(input: {
  githubReady: boolean;
  connected: ReadonlySet<string>;
  /** Connect apps can't be read on this computer: say so instead of claiming "not connected". */
  connectAppsUnavailable: boolean;
  hidden: Readonly<Record<string, boolean>>;
  /** From `tasks.sources.list`: trackers Tasks already reads, with their labels. */
  sources?: ReadonlyMap<string, readonly string[]>;
}): TaskSourceRow[] {
  return SOURCES.map((source) => {
    const reading = input.sources?.get(source.id);
    const connected = Boolean(reading) || (source.id === "github" ? input.githubReady : input.connected.has(source.id));
    const ready = reading?.length ? `${source.ready.replace(/\.$/, "")} · ${reading.slice(0, 3).join(", ")}${reading.length > 3 ? ` +${reading.length - 3}` : ""}` : source.ready;
    const hidden = Boolean(input.hidden[source.id]);
    const steps: TaskSourceStep[] = [
      {
        id: "connect", title: `Connect ${source.name}`, done: connected,
        description: !connected && source.id !== "github" && input.connectAppsUnavailable ? "Connect apps isn't reachable on this computer yet." : source.connect,
      },
      { id: "show", title: "Show in tasks", description: `Show ${source.name} in Tasks and boards.`, done: !hidden },
    ];
    return {
      id: source.id,
      name: source.name,
      description: connected ? ready : source.pending,
      ready: connected,
      hidden,
      steps,
      stepsDone: steps.filter((step) => step.done).length,
    };
  });
}

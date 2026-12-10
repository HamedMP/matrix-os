import { z } from "zod/v4";
import { TaskSchema, type Task, type TaskSource } from "@matrix-os/contracts/tasks";
import type { BotIntegrationClient, BotIntegrationConnection } from "../bots/integration-client.js";

/**
 * Studio Tasks rows from the owner's connected Linear and GitHub accounts (spec 2797), read through the
 * typed `list_assigned_issues` actions on the read-only integration route. One page per account.
 */
export const EXTERNAL_PAGE_SIZE = 50;

export type IntegrationReader = Pick<BotIntegrationClient, "inventory" | "call">;
export interface ExternalRow { task: Task; source: TaskSource }

const Name = z.string().min(1).max(500);
// Unknown provider fields are stripped; only these reach a row.
const LinearViewerSchema = z.object({ viewer: z.object({ assignedIssues: z.object({
  nodes: z.array(z.object({
    identifier: z.string().regex(/^[A-Za-z0-9]{1,20}-\d{1,9}$/),
    title: Name,
    url: z.string().max(500),
    state: z.object({ name: Name }),
    team: z.object({ key: z.string().regex(/^[A-Za-z0-9]{1,20}$/), name: Name }),
    project: z.object({ name: Name }).nullable().optional(),
  })).max(EXTERNAL_PAGE_SIZE),
}) }) });
/** The GraphQL body `{ data: { viewer } }`; a proxy that already unwrapped it passes `{ viewer }`. */
const LinearWrappedSchema = z.object({ data: LinearViewerSchema });
const GITHUB_NAME = /^[A-Za-z0-9._-]{1,100}$/;
const GithubReplySchema = z.array(z.object({
  number: z.number().int().positive(),
  title: Name,
  html_url: z.string().max(500),
  pull_request: z.unknown().optional(),
  repository: z.object({ name: z.string().regex(GITHUB_NAME), full_name: z.string().max(201) }),
})).max(EXTERNAL_PAGE_SIZE);

const clip = (value: string, max: number) => value.trim().slice(0, max);

/** A row and its source, or null when the provider row does not fit the contract (it is skipped, not fatal). */
function row(task: unknown, source: TaskSource): ExternalRow | null {
  const parsed = TaskSchema.safeParse(task);
  return parsed.success ? { task: parsed.data, source } : null;
}

export function linearRows(data: unknown): ExternalRow[] {
  const wrapped = LinearWrappedSchema.safeParse(data);
  const bare = wrapped.success ? null : LinearViewerSchema.safeParse(data);
  const reply = wrapped.success ? wrapped.data.data : bare?.success ? bare.data : null;
  if (!reply) throw new Error("Unexpected Linear reply");
  const page = reply.viewer.assignedIssues;
  return page.nodes.flatMap((issue) => {
    const source: TaskSource = { id: `linear-${issue.team.key}`, kind: "linear", label: `Linear · ${issue.team.key}` };
    const mapped = row({
      id: `linear:${issue.identifier}`, sourceId: source.id, key: issue.identifier, title: clip(issue.title, 200),
      project: clip(issue.project?.name ?? issue.team.name, 80), state: clip(issue.state.name, 40), agent: null, url: issue.url,
    }, source);
    return mapped ? [mapped] : [];
  });
}

export function githubRows(data: unknown): ExternalRow[] {
  const reply = GithubReplySchema.safeParse(data);
  if (!reply.success) throw new Error("Unexpected GitHub reply");
  return reply.data.flatMap((issue) => {
    if (issue.pull_request !== undefined && issue.pull_request !== null) return [];
    const [owner, repo] = issue.repository.full_name.split("/");
    if (!owner || !repo || !GITHUB_NAME.test(owner) || repo !== issue.repository.name) return [];
    const source: TaskSource = { id: `github-${owner}-${repo}`.slice(0, 140), kind: "github", label: `GitHub · ${repo}`.slice(0, 60) };
    const mapped = row({
      id: `github:${owner}:${repo}#${issue.number}`, sourceId: source.id, key: `#${issue.number}`, title: clip(issue.title, 200),
      project: repo.slice(0, 80), state: "Open", agent: null, url: issue.html_url,
    }, source);
    return mapped ? [mapped] : [];
  });
}

const READERS = {
  linear: { params: { first: EXTERNAL_PAGE_SIZE }, rows: linearRows },
  github: { params: { per_page: EXTERNAL_PAGE_SIZE }, rows: githubRows },
} as const;
export type ExternalService = keyof typeof READERS;
/** At most this many accounts per service are read for one list. */
export const ACCOUNTS_PER_SERVICE = 3;

/** The owner's active Linear and GitHub accounts, a bounded number per service. */
export function externalAccounts(connections: BotIntegrationConnection[]): Array<BotIntegrationConnection & { service: ExternalService }> {
  const counts = new Map<string, number>();
  return connections.filter((connection): connection is BotIntegrationConnection & { service: ExternalService } => {
    if (!Object.hasOwn(READERS, connection.service)) return false;
    const count = counts.get(connection.service) ?? 0;
    counts.set(connection.service, count + 1);
    return count < ACCOUNTS_PER_SERVICE;
  });
}

/** One account's open assigned issues; throws on any failure (the caller logs it and keeps the other sources). */
export async function readAccountIssues(
  client: IntegrationReader, ownerId: string, account: BotIntegrationConnection & { service: ExternalService }, signal: AbortSignal,
): Promise<ExternalRow[]> {
  const reader = READERS[account.service];
  const { data } = await client.call(ownerId, {
    service: account.service, action: "list_assigned_issues", label: account.label, connectionId: account.connectionId,
    params: { ...reader.params }, read: true,
  }, signal);
  return reader.rows(data);
}

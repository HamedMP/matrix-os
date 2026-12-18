/**
 * Fork requests (spec 2797 → rung 4; REST). Forking builds a block, so it may
 * take as long as a build; every other request has the usual timeout. A
 * failure is a fixed local message chosen by the gateway's refusal code, never
 * the gateway's own text.
 */
import { randomUUID } from "@matrix-os/ui/random-uuid";
import type { ForkChange, ForkInfo } from "@matrix-os/contracts/blackboard";
import { logFailure } from "../compose/messages";
import { gatewayHref } from "../host/gateway-href";

const TIMEOUT_MS = 10_000;
/** A fork is a block build: up to 120 s, plus the request around it. */
const BUILD_TIMEOUT_MS = 135_000;
const MAX_FORKS = 100;

const FAILURES: Record<string, string> = {
  not_forkable: "That block cannot be forked.",
  busy: "Another block is being made. Try again when it is done.",
  limit: "Your space already has 100 of your own blocks.",
  no_update: "There is no newer version to merge.",
};
const FAILED = "Matrix could not do that. Try again in a moment.";

export type ForkOutcome<T> = { ok: true; value: T } | { ok: false; message: string };

export const forksKey = (gatewayUrl: string) => ["blackboard", "forks", gatewayUrl] as const;

const mutationId = () => `m_${randomUUID().replace(/-/g, "")}`;

function isVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function readFork(entry: unknown): ForkInfo[] {
  const fork = entry as Partial<ForkInfo> | null;
  const from = fork?.forkedFrom;
  if (typeof fork?.type !== "string" || !fork.type.startsWith("owner.") || typeof fork.name !== "string") return [];
  if (typeof from?.type !== "string" || !isVersion(from.version) || !isVersion(fork.latest)) return [];
  const offer = fork.offer && isVersion(fork.offer.from) && isVersion(fork.offer.to) ? { from: fork.offer.from, to: fork.offer.to } : null;
  return [{ type: fork.type, name: fork.name.slice(0, 80), forkedFrom: { type: from.type, version: from.version }, latest: fork.latest, offer }];
}

/** The response's JSON body, or an empty object when it has none. */
async function readBody(response: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await response.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch (error) {
    logFailure("fork response", error);
    return {};
  }
}

async function send(gatewayUrl: string, path: string, body: unknown, timeoutMs = TIMEOUT_MS): Promise<ForkOutcome<Record<string, unknown>>> {
  try {
    const response = await fetch(gatewayHref(gatewayUrl, `/api/blackboard${path}`), {
      method: "POST", cache: "no-store", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) return { ok: true, value: await readBody(response) };
    const refused = await readBody(response);
    const code = typeof refused.code === "string" ? refused.code : "";
    console.warn("[blackboard] fork request refused:", response.status, code.slice(0, 40));
    return { ok: false, message: FAILURES[code] ?? FAILED };
  } catch (error) {
    logFailure("fork request", error);
    return { ok: false, message: FAILED };
  }
}

function changesOf(value: Record<string, unknown>): ForkChange[] {
  const list = Array.isArray(value.changes) ? value.changes : [];
  return list.flatMap((entry: Partial<ForkChange>) =>
    typeof entry?.viewId === "string" && isVersion(entry.revision) ? [{ viewId: entry.viewId, revision: entry.revision }] : []);
}

export async function loadForks(gatewayUrl: string): Promise<ForkInfo[]> {
  const response = await fetch(gatewayHref(gatewayUrl, "/api/blackboard/forks"), { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Forks request failed (${response.status})`);
  const body = (await response.json()) as { forks?: unknown };
  return Array.isArray(body.forks) ? body.forks.slice(0, MAX_FORKS).flatMap(readFork) : [];
}

export async function forkBlock(gatewayUrl: string, type: string): Promise<ForkOutcome<string>> {
  const result = await send(gatewayUrl, "/forks", { type }, BUILD_TIMEOUT_MS);
  if (!result.ok) return result;
  return typeof result.value.type === "string" ? { ok: true, value: result.value.type } : { ok: false, message: FAILED };
}

const slugOf = (type: string) => encodeURIComponent(type.slice("owner.".length));

/** `use` switches the original's nodes to the fork; `reset` switches the fork's nodes back. */
export async function switchFork(gatewayUrl: string, type: string, action: "use" | "reset"): Promise<ForkOutcome<ForkChange[]>> {
  const result = await send(gatewayUrl, `/forks/${slugOf(type)}/${action}`, { mutationId: mutationId() });
  return result.ok ? { ok: true, value: changesOf(result.value) } : result;
}

export async function undoSwitch(gatewayUrl: string, changes: ForkChange[]): Promise<ForkOutcome<ForkChange[]>> {
  const result = await send(gatewayUrl, "/forks/undo", { mutationId: mutationId(), changes });
  return result.ok ? { ok: true, value: changesOf(result.value) } : result;
}

/** Merges Matrix's update; the value is the fields the owner changed, which stayed theirs. */
export async function mergeFork(gatewayUrl: string, type: string): Promise<ForkOutcome<string[]>> {
  const result = await send(gatewayUrl, `/forks/${slugOf(type)}/merge`, {}, BUILD_TIMEOUT_MS);
  if (!result.ok) return result;
  const conflicts = Array.isArray(result.value.conflicts) ? result.value.conflicts.filter((field): field is string => typeof field === "string").slice(0, 12) : [];
  return { ok: true, value: conflicts };
}

export async function keepFork(gatewayUrl: string, type: string, version: number): Promise<ForkOutcome<null>> {
  const result = await send(gatewayUrl, `/forks/${slugOf(type)}/keep`, { version });
  return result.ok ? { ok: true, value: null } : result;
}

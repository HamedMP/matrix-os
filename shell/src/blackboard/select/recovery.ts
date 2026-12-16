/**
 * Recovery requests (spec 2797 → Versions; REST). Revisions are append only:
 * restoring writes a new revision equal to an old one, and Undo is
 * `restore(revision - 1)`. A space-only change is undone by writing the
 * space's earlier theme and composer back. Every request has a timeout, and a
 * failure is a plain `false`: callers keep what is on screen until the
 * gateway confirms.
 */
import { randomUUID } from "@matrix-os/ui/random-uuid";
import type { Space } from "@matrix-os/contracts/blackboard";
import { logFailure } from "../compose/messages";
import { gatewayHref } from "../host/gateway-href";

const TIMEOUT_MS = 10_000;

export interface VersionEntry {
  revision: number;
  summary: string;
  author: "owner" | "kernel";
  at: string;
}

const mutationId = () => `m_${randomUUID().replace(/-/g, "")}`;

function request(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { cache: "no-store", ...init, headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

function isEntry(value: unknown): value is VersionEntry {
  const entry = value as Partial<VersionEntry> | null;
  return typeof entry?.revision === "number" && typeof entry.summary === "string" && typeof entry.at === "string"
    && (entry.author === "owner" || entry.author === "kernel");
}

export async function listVersions(gatewayUrl: string, viewId: string): Promise<VersionEntry[]> {
  const response = await request(gatewayHref(gatewayUrl, `/api/blackboard/views/${encodeURIComponent(viewId)}/versions?limit=50`));
  if (!response.ok) throw new Error(`Versions request failed (${response.status})`);
  const body: unknown = await response.json();
  return Array.isArray(body) ? body.filter(isEntry).slice(0, 50) : [];
}

export async function restoreRevision(gatewayUrl: string, viewId: string, revision: number): Promise<boolean> {
  try {
    const response = await request(gatewayHref(gatewayUrl, `/api/blackboard/views/${encodeURIComponent(viewId)}/restore`), {
      method: "POST",
      body: JSON.stringify({ revision, mutationId: mutationId() }),
    });
    if (!response.ok) console.warn("[blackboard] restore refused:", response.status);
    return response.ok;
  } catch (error) {
    logFailure("restore", error);
    return false;
  }
}

/** True when a turn changed what the space looks like (theme or composer). */
export function spaceLooksChanged(before: Space | null, after: Space | null): boolean {
  if (!before || !after) return false;
  return JSON.stringify([before.theme, before.composer]) !== JSON.stringify([after.theme, after.composer]);
}

/** Writes the earlier theme and composer back onto the space's current revision. */
export async function revertSpace(gatewayUrl: string, before: Space): Promise<boolean> {
  try {
    const current = await request(gatewayHref(gatewayUrl, "/api/blackboard/space"));
    if (!current.ok) return false;
    const { revision } = (await current.json()) as { revision?: unknown };
    if (typeof revision !== "number") return false;
    const response = await request(gatewayHref(gatewayUrl, "/api/blackboard/space"), {
      method: "PATCH",
      body: JSON.stringify({ baseRevision: revision, mutationId: mutationId(), patch: { theme: before.theme, composer: before.composer } }),
    });
    if (!response.ok) console.warn("[blackboard] space undo refused:", response.status);
    return response.ok;
  } catch (error) {
    logFailure("space undo", error);
    return false;
  }
}

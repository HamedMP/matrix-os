import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import type { Context } from "hono";
import { DiscoveryError } from "../../../packages/gateway/src/discovery/errors.js";
import type { DiscoveryActor } from "../../../packages/gateway/src/discovery/principal.js";
import type { DiscoveryFeatureGate, DiscoveryFlag } from "../../../packages/gateway/src/discovery/feature-gate.js";

export async function createTestDb() {
  const pglite = await KyselyPGlite.create();
  const db = new Kysely<any>({ dialect: pglite.dialect });
  return { db, async destroy() { await db.destroy(); } };
}

/** Header-driven actor for route tests: `x-test-actor: admin|member|none`. */
export function headerActor(c: Context): DiscoveryActor {
  const role = c.req.header("x-test-actor");
  if (role === "admin") return { actorId: "owner_1", role: "admin" };
  if (role === "member") return { actorId: "member_1", role: "member" };
  if (role?.startsWith("member:")) return { actorId: role.slice(7), role: "member" };
  throw new DiscoveryError("unauthorized");
}

export function staticGate(on: readonly DiscoveryFlag[] | "all"): DiscoveryFeatureGate & { set(flags: readonly DiscoveryFlag[] | "all"): void } {
  let current = on;
  return {
    async isEnabled(flag) { return current === "all" || current.includes(flag); },
    set(flags) { current = flags; },
  };
}

export const programmeBody = { title: "Finance ops discovery", purpose: "Find what to automate", teams: ["Finance", "Operations", "Sales", "HR"], weeks: 6 };

/**
 * A member's own start, as the product requires it: the organiser has invited them, and they
 * agree to the exact consent card they were shown (its hash comes from `mine`).
 */
export async function startAsInvitedMember(
  app: { request: (r: Request) => Response | Promise<Response> },
  runtime: { interviews: { invite: (pid: string, iid: string, batch: never) => Promise<unknown> } | null },
  pid: string,
  iid: string,
  actor: `member:${string}`,
  options: { roleLabel?: string; teamLabel?: string; displayName?: string } = {},
): Promise<Response> {
  const actorId = actor.slice(7);
  await runtime.interviews!.invite(pid, iid, { people: [{ kind: "member", actorId, displayName: options.displayName ?? "Member", roleLabel: options.roleLabel ?? "", teamLabel: options.teamLabel ?? "" }], message: "", dueAt: null } as never);
  const mine = await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/mine`, { actor }))).json() as { consentCard: { cardHash: string; policyVersion: string } };
  return app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/sessions`, { method: "POST", actor, body: { mode: "text", consent: { decision: "agreed", policyVersion: mine.consentCard.policyVersion, cardHash: mine.consentCard.cardHash } } }));
}

export function req(path: string, init: { method?: string; actor?: "admin" | "member" | "none" | `member:${string}`; body?: unknown; raw?: string } = {}) {
  const headers: Record<string, string> = { "x-test-actor": init.actor ?? "admin" };
  if (init.body !== undefined || init.raw !== undefined) headers["content-type"] = "application/json";
  return new Request(`http://gateway.test${path}`, {
    method: init.method ?? "GET",
    headers,
    ...(init.raw !== undefined ? { body: init.raw } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

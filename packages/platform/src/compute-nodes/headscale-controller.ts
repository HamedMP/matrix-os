import { z } from "zod/v4";

import { readBoundedHostJson } from "../speech/host-readiness.js";

const providerId = z.string().regex(/^[1-9][0-9]{0,19}$/);
const ownerName = z.string().regex(/^matrix-[a-z0-9-]{1,56}$/);
const namespace = z.object({ id: providerId, name: ownerName });
const node = z.object({
  id: providerId,
  user: z.object({ id: providerId }).nullable(),
  preAuthKey: z.object({ id: providerId }).nullish(),
});
const createdKey = z.object({
  preAuthKey: z.object({
    user: z.object({ id: providerId }), id: providerId,
    key: z.string().min(1).max(2048), expiration: z.iso.datetime(),
    reusable: z.literal(false).optional(), used: z.literal(false).optional(),
    ephemeral: z.literal(false).optional(), aclTags: z.array(z.never()).optional(),
  }),
});
const ownerOnlyPolicy = z.strictObject({
  acls: z.tuple([z.strictObject({
    action: z.literal("accept"), src: z.tuple([z.literal("autogroup:member")]),
    dst: z.tuple([z.literal("autogroup:self:*")]),
  })]),
});

function unavailable(): Error {
  return new Error("Managed network unavailable");
}

/** Headscale v1 admin HTTP API. The origin and token come only from platform configuration. */
export class HeadscaleController {
  readonly #origin: string;
  readonly #token: string;
  readonly #request: (url: string, init: RequestInit) => Promise<Response>;
  readonly #now: () => number;

  constructor(origin: string, token: string, request = (url: string, init: RequestInit) => fetch(url, init), now = Date.now) {
    const url = URL.canParse(origin) ? new URL(origin) : null;
    if (!url || url.protocol !== "https:" || url.origin !== origin || !token) throw unavailable();
    this.#origin = origin;
    this.#token = token;
    this.#request = request;
    this.#now = now;
  }

  async #call(path: string, method = "GET", body?: object, absentOk = false): Promise<unknown> {
    try {
      const response = await this.#request(this.#origin + "/api/v1/" + path, {
        method, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5_000),
        headers: { authorization: "Bearer " + this.#token, "content-type": "application/json" },
        body: body && JSON.stringify(body),
      });
      if (absentOk && response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      const result = await readBoundedHostJson(response, 256 * 1024);
      if (result === undefined) throw unavailable();
      return result;
    } catch (error) {
      // Transport, JSON and HTTP diagnostics can all contain admin or enrollment credentials.
      if (error instanceof Error && error.message === "Managed network unavailable") throw error;
      throw unavailable();
    }
  }

  /** Retries resolve the same opaque owner name if a successful create reply was lost. */
  async ensureUser(name: string) {
    if (!ownerName.safeParse(name).success) throw unavailable();
    const reply = await this.#call("user?name=" + encodeURIComponent(name));
    const listed = z.object({ users: z.array(namespace).max(1).default([]) }).safeParse(reply);
    if (!listed.success) throw unavailable();
    const found = listed.data.users[0];
    if (found && found.name === name) return found;
    if (found) throw unavailable();
    const created = z.object({ user: namespace }).safeParse(await this.#call("user", "POST", { name }));
    if (!created.success || created.data.user.name !== name) throw unavailable();
    return created.data.user;
  }

  async checkPolicy() {
    const reply = z.object({ policy: z.string().max(4096) }).safeParse(await this.#call("policy"));
    if (!reply.success) throw unavailable();
    let policy: unknown;
    try {
      policy = JSON.parse(reply.data.policy);
    } catch (error) {
      if (error instanceof SyntaxError) throw unavailable();
      throw error;
    }
    if (!ownerOnlyPolicy.safeParse(policy).success) throw unavailable();
  }

  async issue(userId: string, expiration: string) {
    const deadline = Date.parse(expiration);
    if (!providerId.safeParse(userId).success || !Number.isFinite(deadline)) throw unavailable();
    await this.checkPolicy();
    const remaining = deadline - this.#now();
    if (remaining <= 0 || remaining > 120_000) throw unavailable();
    const reply = createdKey.safeParse(await this.#call("preauthkey", "POST", {
      user: userId, reusable: false, ephemeral: false, expiration, aclTags: [],
    }));
    if (!reply.success) throw unavailable();
    const key = reply.data.preAuthKey;
    if (key.user.id !== userId || Date.parse(key.expiration) !== deadline || deadline <= this.#now()) throw unavailable();
    return { keyId: key.id, authKey: key.key, expiresAt: key.expiration };
  }

  async expiredUnused(userId: string, keyId: string) {
    if (!providerId.safeParse(userId).success || !providerId.safeParse(keyId).success) throw unavailable();
    const result = await this.#call("preauthkey");
    const entry = z.object({
      id: providerId, user: z.object({ id: providerId }), used: z.boolean().default(false),
      reusable: z.boolean().default(false), expiration: z.iso.datetime(),
    });
    const parsed = z.object({ preAuthKeys: z.array(entry) }).safeParse(result);
    if (!parsed.success) throw unavailable();
    const found = parsed.data.preAuthKeys.find(item => item.id === keyId);
    return Boolean(found && found.user.id === userId && !found.used && !found.reusable &&
      Date.parse(found.expiration) + 30_000 <= this.#now());
  }

  /** An outbox job supplies the recorded grant. No caller-supplied node ID is used for deletion. */
  async revoke(user: z.infer<typeof namespace>, keyId: string) {
    if (!namespace.safeParse(user).success || !providerId.safeParse(keyId).success) throw unavailable();
    await this.#call("preauthkey/expire", "POST", { id: keyId }, true);
    // Headscale filters by user NAME on list and returns immutable user IDs on nodes.
    const reply = await this.#call("node?user=" + encodeURIComponent(user.name));
    const listed = z.object({ nodes: z.array(node) }).safeParse(reply);
    if (!listed.success) throw unavailable();
    for (const candidate of listed.data.nodes) {
      if (candidate.user?.id === user.id && candidate.preAuthKey?.id === keyId) {
        await this.#call("node/" + candidate.id, "DELETE", undefined, true);
      }
    }
  }
}

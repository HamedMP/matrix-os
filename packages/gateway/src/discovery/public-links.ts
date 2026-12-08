import { z } from "zod/v4";
import type { LinkVerification } from "@matrix-os/contracts/discovery";
import { DiscoveryError } from "./errors.js";

export const PublicLinkSchema = z.strictObject({
  slug: z.string().regex(/^[a-z2-7]{26}$/),
  status: z.enum(["active", "paused", "expired"]),
  expiresAt: z.iso.datetime(),
});
export type PublicLink = z.infer<typeof PublicLinkSchema>;

/** The platform's link index for this computer (spec 2790 A3). */
export interface DiscoveryPublicLinksPort {
  /** `verification` is the admin's "Email codes for outside respondents" setting (R38). */
  create(input: { programmeId: string; interviewId: string; expiresInDays: number; verification: LinkVerification }): Promise<{ slug: string; expiresAt: string }>;
  list(interviewId: string): Promise<PublicLink[]>;
  setStatus(slug: string, status: "active" | "paused" | "revoked"): Promise<void>;
}

/** Talks to `/internal/containers/<handle>/discovery/links` with this machine's runtime token. */
export function createPlatformPublicLinks(options: { platformUrl: string; token: string; handle: string; runtimeSlot?: string; fetch?: typeof fetch }): DiscoveryPublicLinksPort {
  const base = new URL(options.platformUrl);
  if (!["https:", "http:"].includes(base.protocol) || base.username || base.password) throw new Error("Invalid platform URL");
  const doFetch = options.fetch ?? fetch;
  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    const target = new URL(`/internal/containers/${encodeURIComponent(options.handle)}/discovery${path}`, base);
    if (options.runtimeSlot) target.searchParams.set("runtimeSlot", options.runtimeSlot);
    let response: Response;
    try {
      response = await doFetch(target, {
        method,
        headers: { authorization: `Bearer ${options.token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error: unknown) {
      console.warn("[discovery] platform link request failed", error instanceof Error ? error.name : "UnknownError");
      throw new DiscoveryError("unavailable");
    }
    if (response.status === 404) { await response.body?.cancel(); throw new DiscoveryError("not_found"); }
    if (!response.ok) { await response.body?.cancel(); throw new DiscoveryError("unavailable"); }
    const text = await response.text();
    if (text.length > 64 * 1024) throw new DiscoveryError("unavailable");
    try {
      return JSON.parse(text);
    } catch (error: unknown) {
      if (error instanceof SyntaxError) throw new DiscoveryError("unavailable");
      throw error;
    }
  }
  return {
    async create(input) {
      // The platform's link schema is strict and has no verification field: it always asks for an
      // email code. Send only what it accepts until it can honour "none".
      const payload = { programmeId: input.programmeId, interviewId: input.interviewId, expiresInDays: input.expiresInDays };
      const parsed = z.object({ slug: z.string().regex(/^[a-z2-7]{26}$/), expiresAt: z.iso.datetime() }).safeParse(await call("POST", "/links", payload));
      if (!parsed.success) throw new DiscoveryError("unavailable");
      return parsed.data;
    },
    async list(interviewId) {
      const parsed = z.object({ items: z.array(PublicLinkSchema).max(20) }).safeParse(await call("GET", `/links?interviewId=${encodeURIComponent(interviewId)}`));
      if (!parsed.success) throw new DiscoveryError("unavailable");
      return parsed.data.items;
    },
    async setStatus(slug, status) {
      await call("POST", `/links/${encodeURIComponent(slug)}/status`, { status });
    },
  };
}

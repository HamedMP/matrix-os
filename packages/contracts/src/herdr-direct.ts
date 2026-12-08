import { z } from "zod/v4";

export const HERDR_DIRECT_WS_PATH = "/ws/herdr/direct";
export const HERDR_DIRECT_TICKET_TTL_MS = 60_000;
export const HERDR_DIRECT_TICKET_SKEW_MS = 5_000;
const MAX_USED_TICKETS = 10_000;
const SIGNATURE_CONTEXT = "matrix:herdr-direct:v1.";

export const HERDR_LABEL = {
  owner: "matrix.owner",
  workspace: "matrix.workspace",
  tab: "matrix.tab",
  parent: "matrix.parent",
  lifetime: "matrix.lifetime",
  theme: "matrix.theme",
} as const;
export const MATRIX_OWNER_VALUE = "matrix";

export const HerdrDirectComputerIdSchema = z.union([
  z.uuid(),
  // Slot names are used by the Computers inventory. Tickets use the resolved machine ID.
  z.string().max(32).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/),
]);

const IdentitySchema = z.string().max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/);
const TimeSchema = z.number().int().nonnegative();
export const HerdrDirectTicketClaimsSchema = z.strictObject({
  computerId: IdentitySchema,
  ownerId: IdentitySchema,
  jti: z.uuidv4(),
  iat: TimeSchema,
  exp: TimeSchema,
}).refine(({ iat, exp }) => exp - iat === HERDR_DIRECT_TICKET_TTL_MS);
export type HerdrDirectTicketClaims = z.infer<typeof HerdrDirectTicketClaimsSchema>;

export const HerdrDirectTicketSchema = z.string().max(1024).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
export const HerdrTicketKeySchema = z.string().min(32).max(256).regex(/^[!-~]+$/);
export const HerdrCertSha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
export const HerdrTlsServerNameSchema = z.string().max(253)
  .regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i);
export const HerdrHostHeaderSchema = z.string().max(259)
  .regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[1-9][0-9]{0,4})?$/i)
  .refine((value) => URL.canParse(`https://${value}/`));

export const HerdrDirectDescriptorSchema = z.strictObject({
  url: z.string().max(2048).refine((value) => {
    if (!value.startsWith("wss://") || /[\s\\?#]/.test(value) || !URL.canParse(value)) return false;
    const url = new URL(value);
    return !url.username && !url.password && url.pathname === HERDR_DIRECT_WS_PATH;
  }),
  tlsServerName: HerdrTlsServerNameSchema,
  certSha256: HerdrCertSha256Schema,
  hostHeader: HerdrHostHeaderSchema.optional(),
  ticket: HerdrDirectTicketSchema,
  expiresAt: z.iso.datetime(),
});
export type HerdrDirectDescriptor = z.infer<typeof HerdrDirectDescriptorSchema>;

export const HerdrRouteDescriptorSchema = z.union([
  HerdrDirectDescriptorSchema,
  z.strictObject({ kind: z.literal("relay_only") }),
]);
export type HerdrRouteDescriptor = z.infer<typeof HerdrRouteDescriptorSchema>;

type TicketAudience = Pick<HerdrDirectTicketClaims, "computerId" | "ownerId">;
type PreviousKey = { key: string; rotatedAt: number };
type Env = Readonly<Record<string, string | undefined>>;

export function loadHerdrTicketKey(env: Env): string | null {
  return HerdrTicketKeySchema.safeParse(env.HERDR_DIRECT_TICKET_KEY).data ?? null;
}

export function loadPreviousHerdrTicketKey(env: Env): PreviousKey | undefined {
  const key = HerdrTicketKeySchema.safeParse(env.HERDR_DIRECT_TICKET_PREVIOUS_KEY);
  const rotatedAt = z.iso.datetime().safeParse(env.HERDR_DIRECT_TICKET_ROTATED_AT);
  if (!key.success || !rotatedAt.success) return undefined;
  return { key: key.data, rotatedAt: Date.parse(rotatedAt.data) };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
}

function importKey(key: string) {
  return crypto.subtle.importKey("raw", encoder.encode(HerdrTicketKeySchema.parse(key)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function issueHerdrTicket(audience: TicketAudience, key: string, now = Date.now()) {
  const claims = HerdrDirectTicketClaimsSchema.parse({
    ...audience, jti: crypto.randomUUID(), iat: now, exp: now + HERDR_DIRECT_TICKET_TTL_MS,
  });
  const payload = toBase64Url(encoder.encode(JSON.stringify(claims)));
  const signature = await crypto.subtle.sign("HMAC", await importKey(key), encoder.encode(SIGNATURE_CONTEXT + payload));
  return { ticket: `${payload}.${toBase64Url(new Uint8Array(signature))}`, expiresAt: new Date(claims.exp).toISOString() };
}

export function createHerdrTicketVerifier(options: TicketAudience & {
  key: string;
  previous?: PreviousKey;
  bootAt: number;
  now?: () => number;
}) {
  const clock = options.now ?? Date.now;
  const currentKey = importKey(options.key);
  const previous = options.previous;
  const previousKey = previous && importKey(previous.key);
  const rotationCutoff = previous ? previous.rotatedAt + HERDR_DIRECT_TICKET_TTL_MS : -Infinity;
  // Order records by last use. Refuse admissions at capacity until a record
  // expires, so eviction cannot reopen replay.
  const used = new Map<string, number>();
  let highWater = -Infinity;
  let nextPruneAt = 0;

  return {
    async consume(value: string): Promise<HerdrDirectTicketClaims | null> {
      if (!HerdrDirectTicketSchema.safeParse(value).success) return null;
      const [payload, signature] = value.split(".") as [string, string];
      let raw: unknown;
      try {
        raw = JSON.parse(decoder.decode(fromBase64Url(payload)));
      } catch (error: unknown) {
        if (error instanceof SyntaxError || error instanceof TypeError || error instanceof DOMException) return null;
        throw error;
      }
      const parsed = HerdrDirectTicketClaimsSchema.safeParse(raw);
      if (!parsed.success) return null;
      const claims = parsed.data;
      if (claims.computerId !== options.computerId || claims.ownerId !== options.ownerId || claims.iat < options.bootAt) return null;

      const message = encoder.encode(SIGNATURE_CONTEXT + payload);
      const bytes = fromBase64Url(signature);
      const current = await crypto.subtle.verify("HMAC", await currentKey, bytes, message);
      const rotated = !current && previous && previousKey && claims.iat <= previous.rotatedAt
        && highWater <= rotationCutoff && clock() <= rotationCutoff
        && await crypto.subtle.verify("HMAC", await previousKey, bytes, message);

      // No await after this point. Concurrent upgrades cannot consume the same jti.
      const time = highWater = Math.max(highWater, clock());
      if (!current && (!rotated || time > rotationCutoff)) return null;
      const forgetAfter = claims.exp + HERDR_DIRECT_TICKET_SKEW_MS;
      if (claims.iat > time + HERDR_DIRECT_TICKET_SKEW_MS || forgetAfter < time) return null;
      const usedUntil = used.get(claims.jti);
      if (usedUntil !== undefined) {
        used.delete(claims.jti);
        used.set(claims.jti, usedUntil);
        return null;
      }
      if (time >= nextPruneAt) {
        for (const [jti, expiry] of used) if (expiry < time) used.delete(jti);
        nextPruneAt = time + 1_000;
      }
      if (used.size >= MAX_USED_TICKETS) return null;
      used.set(claims.jti, forgetAfter);
      return claims;
    },
  };
}

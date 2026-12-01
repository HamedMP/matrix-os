import { z } from 'zod/v4';
import type { UserMachineRecord } from './db.js';
import { ClerkUserIdSchema, RuntimeSlotSchema } from './customer-vps-schema.js';

export const VpsMetaSchema = z.object({
  version: z.literal(1),
  userId: ClerkUserIdSchema,
  machineId: z.uuid(),
  hetznerServerId: z.number().int().positive(),
  imageVersion: z.string().min(1).max(128),
  status: z.literal('running'),
  provisionedAt: z.string().datetime(),
  lastSyncAt: z.string().datetime(),
  publicIPv4: z.ipv4(),
  publicIPv6: z.union([z.ipv6(), z.cidrv6()]).optional(),
});

export type VpsMeta = z.infer<typeof VpsMetaSchema>;

const CUSTOMER_VPS_R2_READ_TIMEOUT_MS = 10_000;
const CUSTOMER_VPS_R2_WRITE_TIMEOUT_MS = 30_000;
const StrictIsoDateTimeSchema = z.string().datetime();

export interface CustomerVpsSystemStore {
  writeVpsMeta(meta: VpsMeta): Promise<void>;
  hasDbLatest(clerkUserId: string, runtimeSlot?: string): Promise<boolean>;
}

export interface CustomerVpsObjectStore {
  putObject(
    key: string,
    body: string | Uint8Array | ReadableStream<Uint8Array>,
    options?: { signal?: AbortSignal },
  ): Promise<{ etag?: string }>;
  getObject(
    key: string,
    options?: { signal?: AbortSignal },
  ): Promise<{ body: ReadableStream | null; etag?: string; contentLength?: number }>;
  getPresignedGetUrl?(key: string, expiresIn?: number): Promise<string>;
}

export function buildVpsMeta(machine: UserMachineRecord, nowIso: string): VpsMeta {
  const meta = {
    version: 1,
    userId: machine.clerkUserId,
    machineId: machine.machineId,
    hetznerServerId: machine.hetznerServerId,
    imageVersion: machine.imageVersion,
    status: 'running',
    provisionedAt: normalizeStrictIsoDateTime(machine.provisionedAt),
    lastSyncAt: normalizeStrictIsoDateTime(nowIso),
    publicIPv4: machine.publicIPv4,
    publicIPv6: machine.publicIPv6 ?? undefined,
  };
  return VpsMetaSchema.parse(meta);
}

function normalizeStrictIsoDateTime(value: string): string {
  if (StrictIsoDateTimeSchema.safeParse(value).success) return value;

  const normalizedPostgresText = value
    .trim()
    .replace(/^(\d{4}-\d{2}-\d{2})\s+/, '$1T')
    .replace(/([+-]\d{2})$/, '$1:00')
    .replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const parsed = new Date(normalizedPostgresText);
  if (!Number.isFinite(parsed.getTime())) return value;
  return parsed.toISOString();
}

export function validateDbLatestPointer(value: string): boolean {
  const primarySnapshot = /^system\/db\/snapshots\/\d{4}-\d{2}-\d{2}T\d{4}Z\.dump$/.test(value);
  const slotSnapshot = /^system\/runtime-slots\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\/db\/snapshots\/\d{4}-\d{2}-\d{2}T\d{4}Z\.dump$/.exec(value);
  return (primarySnapshot || Boolean(slotSnapshot && RuntimeSlotSchema.safeParse(slotSnapshot[1]).success)) &&
    !value.includes('..') &&
    !value.includes(':') &&
    !/[\x00-\x1f\x7f]/.test(value);
}

function buildDbLatestKey(runtimeSlot = 'primary'): string {
  const parsedSlot = RuntimeSlotSchema.parse(runtimeSlot);
  return parsedSlot === 'primary'
    ? 'system/db/latest'
    : `system/runtime-slots/${parsedSlot}/db/latest`;
}

function isSafeRelativeSystemKey(value: string): boolean {
  return value.startsWith('system/') &&
    !value.startsWith('/') &&
    !value.includes('..') &&
    !value.includes('://') &&
    !/[\x00-\x1f\x7f]/.test(value);
}

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { name?: unknown; $metadata?: { httpStatusCode?: unknown } };
  return candidate.name === 'NoSuchKey' ||
    candidate.name === 'NotFound' ||
    candidate.$metadata?.httpStatusCode === 404;
}

async function readObjectText(body: ReadableStream<Uint8Array> | null): Promise<string | null> {
  if (!body) return null;
  const reader = body.getReader();
  const bytes = Buffer.alloc(512);
  let length = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) return bytes.subarray(0, length).toString('utf8');
      if (length + part.value.length > bytes.length) return null;
      bytes.set(part.value, length);
      length += part.value.length;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

export function buildCustomerVpsR2Key(
  r2PrefixRoot: string,
  clerkUserId: string,
  relativeKey: string,
): string {
  const userId = ClerkUserIdSchema.parse(clerkUserId);
  if (!isSafeRelativeSystemKey(relativeKey)) {
    throw new Error('Invalid customer VPS system key');
  }
  const root = r2PrefixRoot.replace(/^\/+|\/+$/g, '');
  if (!root || root.includes('..') || root.includes('://') || /[\x00-\x1f\x7f]/.test(root)) {
    throw new Error('Invalid customer VPS R2 prefix');
  }
  return `${root}/${userId}/${relativeKey}`;
}

export function createCustomerVpsSystemStore(options: {
  r2: CustomerVpsObjectStore;
  r2PrefixRoot: string;
}): CustomerVpsSystemStore {
  return {
    async writeVpsMeta(meta) {
      const parsed = VpsMetaSchema.parse(meta);
      await options.r2.putObject(
        buildCustomerVpsR2Key(options.r2PrefixRoot, parsed.userId, 'system/vps-meta.json'),
        `${JSON.stringify(parsed, null, 2)}\n`,
        { signal: AbortSignal.timeout(CUSTOMER_VPS_R2_WRITE_TIMEOUT_MS) },
      );
    },

    async hasDbLatest(clerkUserId, runtimeSlot) {
      try {
        const object = await options.r2.getObject(
          buildCustomerVpsR2Key(options.r2PrefixRoot, clerkUserId, buildDbLatestKey(runtimeSlot)),
          { signal: AbortSignal.timeout(CUSTOMER_VPS_R2_READ_TIMEOUT_MS) },
        );
        const pointer = await readObjectText(object.body);
        return pointer !== null && validateDbLatestPointer(pointer.trim());
      } catch (err: unknown) {
        if (isNotFoundError(err)) return false;
        throw err;
      }
    },
  };
}

export function createNoopCustomerVpsSystemStore(): CustomerVpsSystemStore {
  return {
    async writeVpsMeta() {
      return;
    },
    async hasDbLatest() {
      return false;
    },
  };
}

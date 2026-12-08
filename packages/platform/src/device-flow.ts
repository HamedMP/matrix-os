import { randomBytes } from 'node:crypto';
import type { DeviceApprovalDetails, DeviceClientMetadata } from '@matrix-os/contracts/lifecycle';
import type { PlatformDB } from './db.js';
import { isTrustedNativeDeviceClient, type TrustedNativeDeviceClient } from './sync-jwt.js';

// RFC 8628 §6.1 example alphabet: 20-char consonants only.
// Excludes vowels (no offensive accidental words) and visually
// ambiguous characters (no I/O/0/1/L). Generates a code that's
// safe to display in a verification URL.
export const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
const USER_CODE_LENGTH = 8;
const DEVICE_CODE_BYTES = 32;
/** `expires_at` of a denied code: expired for every revision and every clock. */
const DENIED_EXPIRES_AT = 0;

export interface DeviceCodeIssue {
  deviceCode: string;
  userCode: string; // dashed: XXXX-XXXX
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

// Non-secret display data surfaced to the signing-in client (e.g. the desktop
// app's sidebar). Never includes anything sensitive — just what we'd show on a
// profile chip.
export interface DeviceProfile {
  displayName?: string;
  imageUrl?: string;
  email?: string;
}

export interface IssuedToken {
  token: string;
  expiresAt: number; // epoch ms
  handle: string;
  profile?: DeviceProfile;
}

export interface IssueTokenInput {
  clerkUserId: string;
  runtimeSlot?: string;
  handle?: string;
  verifiedHumanDeviceClient?: TrustedNativeDeviceClient;
}

export interface DeviceApprovalTarget {
  handle: string;
  runtimeSlot: string;
}

export class DeviceApprovalError extends Error {
  readonly code = 'computer_unavailable';

  constructor() {
    super('Selected computer unavailable');
    this.name = 'DeviceApprovalError';
  }
}

export type DevicePollResult =
  | { status: 'pending' }
  /** The owner pressed Deny on the approval page (spec 2792 LC-2); the code is gone. */
  | { status: 'denied' }
  | { status: 'slow_down' }
  | { status: 'expired' }
  | {
      status: 'approved';
      token: string;
      expiresAt: number;
      handle: string;
      clerkUserId: string;
      runtimeSlot?: string;
      profile?: DeviceProfile;
    };

export interface DeviceFlowConfig {
  db: PlatformDB;
  verificationBase: string;
  expiresInSec?: number; // default 900
  intervalSec?: number; // default 5
  maxInFlightPolls?: number; // default 1024
  issueTokenTimeoutMs?: number; // default 30000
  resolveApprovalTarget?: (
    db: PlatformDB,
    input: { clerkUserId: string; runtimeSlot: string },
  ) => Promise<DeviceApprovalTarget | null>;
  now?: () => number;
  random?: (bytes: number) => Buffer;
  issueToken?: (input: IssueTokenInput) => Promise<IssuedToken>;
}

/** Recorded with a new code so the approval page can say what is asking (LC-2). */
export interface DeviceCodeRequestContext {
  client?: DeviceClientMetadata;
  trustedNativeClient?: TrustedNativeDeviceClient;
  /** Already reduced to IPv4 /24 or IPv6 /48 by the caller. */
  ipPrefix?: string | null;
}

export interface DeviceFlow {
  createDeviceCode(context?: DeviceCodeRequestContext): Promise<DeviceCodeIssue>;
  /** Pending metadata, or a retry for the same verified owner of a still-valid approval. */
  getApprovalDetails(userCode: string, owner?: string): Promise<DeviceApprovalDetails | 'approved_by_owner' | null>;
  /**
   * Denies a pending code and expires it in one statement, so a revision that
   * predates Deny refuses it as well. The next poll here answers `denied`.
   * False when nothing pending matched (including a repeat Deny).
   */
  denyDeviceCode(userCode: string): Promise<boolean>;
  pollDeviceCode(deviceCode: string): Promise<DevicePollResult>;
  approveDeviceCode(userCode: string, clerkUserId: string, runtimeSlot?: string, approvalSource?: 'clerk'): Promise<void>;
}

export function formatUserCode(raw: string): string {
  if (raw.length !== USER_CODE_LENGTH) {
    return raw;
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function normalizeUserCode(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}

function generateUserCode(random: (bytes: number) => Buffer): string {
  // Rejection sampling so the alphabet's bias is uniform. 20 chars fit in
  // 5 bits with bias; we sample a byte and discard >= 200 (10 * 20) to keep
  // the per-character distribution flat.
  const out: string[] = [];
  while (out.length < USER_CODE_LENGTH) {
    const buf = random(USER_CODE_LENGTH * 2);
    for (const byte of buf) {
      if (byte >= 200) continue;
      out.push(USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length]);
      if (out.length === USER_CODE_LENGTH) break;
    }
  }
  return out.join('');
}

function generateDeviceCode(random: (bytes: number) => Buffer): string {
  return random(DEVICE_CODE_BYTES).toString('base64url');
}

/**
 * `device_codes.created_at` is BIGINT epoch ms; the production Postgres driver
 * returns it as a string ("1700000000000"), PGlite as a number.
 */
export function requestedAtIso(value: number | string | bigint): string {
  return new Date(Number(value)).toISOString();
}

export function createDeviceFlow(config: DeviceFlowConfig): DeviceFlow {
  const expiresInSec = config.expiresInSec ?? 900;
  const intervalSec = config.intervalSec ?? 5;
  const maxInFlightPolls = Math.max(1, config.maxInFlightPolls ?? 1024);
  const issueTokenTimeoutMs = Math.max(1, config.issueTokenTimeoutMs ?? 30_000);
  const now = config.now ?? (() => Date.now());
  const random = config.random ?? ((n: number) => randomBytes(n));
  const inFlightPolls = new Map<string, Promise<DevicePollResult>>();
  const issueToken =
    config.issueToken ??
    (() => {
      throw new Error(
        'createDeviceFlow: issueToken not configured -- cannot approve device codes',
      );
    });

  // A denied row is already expired (see denyDeviceCode); it stays for one code
  // lifetime after the denial, so every poll in that window answers denied.
  async function gcExpired(threshold: number): Promise<void> {
    await config.db.ready;
    await config.db.executor
      .deleteFrom('device_codes')
      .where('expires_at', '<', threshold)
      .where((eb) => eb.or([
        eb('denied_at', 'is', null),
        eb('denied_at', '<', threshold - expiresInSec * 1000),
      ]))
      .execute();
  }

  return {
    async createDeviceCode(context: DeviceCodeRequestContext = {}): Promise<DeviceCodeIssue> {
      const ts = now();
      await gcExpired(ts);

      // Retry on user_code collision (extremely rare but possible).
      for (let attempt = 0; attempt < 5; attempt++) {
        const userCodeRaw = generateUserCode(random);
        const deviceCode = generateDeviceCode(random);
        try {
          await config.db.executor
            .insertInto('device_codes')
            .values({
              device_code: deviceCode,
              user_code: userCodeRaw,
              clerk_user_id: null,
              runtime_slot: null,
              runtime_handle: null,
              expires_at: ts + expiresInSec * 1000,
              last_polled_at: null,
              created_at: ts,
              ...(context.trustedNativeClient ? { trusted_native_client_id: context.trustedNativeClient } : {}),
              ...(context.client ? {
                client_kind: context.client.kind,
                client_label: context.client.label ?? null,
                client_host_label: context.client.hostLabel ?? null,
              } : {}),
              ...(context.ipPrefix ? { request_ip_prefix: context.ipPrefix } : {}),
            })
            .execute();

          const userCode = formatUserCode(userCodeRaw);
          return {
            deviceCode,
            userCode,
            verificationUri: `${config.verificationBase}/auth/device?user_code=${userCode}`,
            expiresIn: expiresInSec,
            interval: intervalSec,
          };
        } catch (err) {
          if (
            err instanceof Error &&
            /UNIQUE/i.test(err.message) &&
            attempt < 4
          ) {
            continue;
          }
          throw err;
        }
      }
      throw new Error('Failed to allocate unique user_code after 5 attempts');
    },

    async pollDeviceCode(deviceCode: string): Promise<DevicePollResult> {
      const ts = now();
      const existingPoll = inFlightPolls.get(deviceCode);
      if (existingPoll) {
        return existingPoll;
      }
      let resolveIssue!: (value: DevicePollResult) => void;
      let rejectIssue!: (reason?: unknown) => void;
      const issuePromise = new Promise<DevicePollResult>((resolve, reject) => {
        resolveIssue = resolve;
        rejectIssue = reject;
      });
      inFlightPolls.set(deviceCode, issuePromise);

      const claimed = await config.db.transaction(async (trx) => {
        const row = await trx.executor
          .selectFrom('device_codes')
          .selectAll()
          .where('device_code', '=', deviceCode)
          .executeTakeFirst();

        // Before the expiry check: a denial also expires the row. The row stays, so a
        // client whose poll response was lost gets the same denial on its retry;
        // gcExpired removes it one code lifetime after the denial.
        if (row && row.denied_at != null) return { status: 'denied' } as const;

        if (!row || row.expires_at < ts) {
          if (row) {
            await trx.executor
              .deleteFrom('device_codes')
              .where('device_code', '=', deviceCode)
              .execute();
          }
          return { status: 'expired' } as const;
        }

        if (row.last_polled_at && ts - row.last_polled_at < intervalSec * 1000) {
          return { status: 'slow_down' } as const;
        }

        if (!row.clerk_user_id) {
          await trx.executor
            .updateTable('device_codes')
            .set({ last_polled_at: ts })
            .where('device_code', '=', deviceCode)
            .execute();
          return { status: 'pending' } as const;
        }

        return {
          status: 'approved',
          clerkUserId: row.clerk_user_id,
          runtimeSlot: row.runtime_slot,
          runtimeHandle: row.runtime_handle,
        } as const;
      });

      if (claimed.status !== 'approved') {
        resolveIssue(claimed);
        if (inFlightPolls.get(deviceCode) === issuePromise) {
          inFlightPolls.delete(deviceCode);
        }
        return issuePromise;
      }

      // Fail closed when the dedupe map is saturated. Evicting another
      // approved device code's in-flight promise would allow a later poll
      // for that code to issue a duplicate token.
      if (inFlightPolls.size > maxInFlightPolls) {
        const result = { status: 'slow_down' } as const;
        resolveIssue(result);
        if (inFlightPolls.get(deviceCode) === issuePromise) {
          inFlightPolls.delete(deviceCode);
        }
        return issuePromise;
      }

      void (async () => {
        try {
          const consumed = await config.db.transaction(async (trx) => {
            const row = await trx.executor
              .selectFrom('device_codes')
              .selectAll()
              .where('device_code', '=', deviceCode)
              .executeTakeFirst();

            if (!row || row.expires_at < ts) {
              if (row) {
                await trx.executor
                  .deleteFrom('device_codes')
                  .where('device_code', '=', deviceCode)
                  .execute();
              }
              return null;
            }

            if (
              row.clerk_user_id !== claimed.clerkUserId ||
              row.runtime_slot !== claimed.runtimeSlot ||
              row.runtime_handle !== claimed.runtimeHandle
            ) {
              return null;
            }

            return trx.executor
              .deleteFrom('device_codes')
              .where('device_code', '=', deviceCode)
              .returning(['trusted_native_client_id', 'approved_via_clerk'])
              .executeTakeFirst();
          });

          if (!consumed) {
            resolveIssue({ status: 'expired' });
            return;
          }

          const client = consumed.trusted_native_client_id;
          const verifiedHumanDeviceClient = consumed.approved_via_clerk === true && isTrustedNativeDeviceClient(client)
            ? client
            : undefined;
          const issued = await new Promise<IssuedToken>((resolve, reject) => {
            const timer = setTimeout(() => {
              reject(new Error('issueToken timeout'));
            }, issueTokenTimeoutMs);
            void issueToken({
              clerkUserId: claimed.clerkUserId,
              ...(claimed.runtimeSlot ? { runtimeSlot: claimed.runtimeSlot } : {}),
              ...(claimed.runtimeHandle ? { handle: claimed.runtimeHandle } : {}),
              ...(verifiedHumanDeviceClient ? { verifiedHumanDeviceClient } : {}),
            }).then(
              (value) => {
                clearTimeout(timer);
                resolve(value);
              },
              (err: unknown) => {
                clearTimeout(timer);
                reject(err);
              },
            );
          });

          resolveIssue({
            status: 'approved',
            token: issued.token,
            expiresAt: issued.expiresAt,
            handle: issued.handle,
            clerkUserId: claimed.clerkUserId,
            ...(claimed.runtimeSlot ? { runtimeSlot: claimed.runtimeSlot } : {}),
            ...(issued.profile ? { profile: issued.profile } : {}),
          });
        } catch (err: unknown) {
          rejectIssue(err);
        } finally {
          if (inFlightPolls.get(deviceCode) === issuePromise) {
            inFlightPolls.delete(deviceCode);
          }
        }
      })();
      return issuePromise;
    },

    async getApprovalDetails(userCode: string, owner?: string) {
      const normalized = normalizeUserCode(userCode);
      if (normalized.length !== USER_CODE_LENGTH) return null;
      await config.db.ready;
      const row = await config.db.executor
        .selectFrom('device_codes')
        .selectAll()
        .where('user_code', '=', normalized)
        .executeTakeFirst();
      if (!row || row.expires_at < now() || row.denied_at != null) return null;
      if (row.clerk_user_id) return row.clerk_user_id === owner ? 'approved_by_owner' : null;
      const kind = row.client_kind;
      return {
        clientKind: kind === 'cli' || kind === 'electron_desktop' || kind === 'native_mobile' ? kind : null,
        clientLabel: row.client_label ?? null,
        hostLabel: row.client_host_label ?? null,
        requestedAt: requestedAtIso(row.created_at),
        ipPrefix: row.request_ip_prefix ?? null,
      };
    },

    async denyDeviceCode(userCode: string): Promise<boolean> {
      const normalized = normalizeUserCode(userCode);
      if (normalized.length !== USER_CODE_LENGTH) return false;
      const ts = now();
      await config.db.ready;
      // One statement: only a pending, unexpired, unapproved code is denied, and
      // the same write expires it. A platform revision from before Deny does not
      // read denied_at, but it refuses an expired code on approve and on poll, so
      // a rollback cannot approve a denied code. Epoch 0, not `ts`, so no clock
      // difference between instances can make it look live. A repeat Deny
      // matches nothing and changes nothing.
      const denied = await config.db.executor
        .updateTable('device_codes')
        .set({ denied_at: ts, expires_at: DENIED_EXPIRES_AT })
        .where('user_code', '=', normalized)
        .where('clerk_user_id', 'is', null)
        .where('denied_at', 'is', null)
        .where('expires_at', '>=', ts)
        .returning('device_code')
        .executeTakeFirst();
      return Boolean(denied);
    },

    async approveDeviceCode(
      userCode: string,
      clerkUserId: string,
      runtimeSlot?: string,
      approvalSource?: 'clerk',
    ): Promise<void> {
      const ts = now();
      const normalized = normalizeUserCode(userCode);
      await config.db.transaction(async (trx) => {
        const row = await trx.executor
          .selectFrom('device_codes')
          .selectAll()
          .where('user_code', '=', normalized)
          .executeTakeFirst();

        if (!row) {
          throw new Error('Unknown user_code');
        }
        // A denied code cannot be approved afterwards; the client gets a new code.
        // Checked before expiry so the denial stays for the poller to read.
        if (row.denied_at != null) throw new Error('Expired user_code');
        if (row.expires_at < ts) {
          await trx.executor
            .deleteFrom('device_codes')
            .where('user_code', '=', normalized)
            .execute();
          throw new Error('Expired user_code');
        }
        if (row.clerk_user_id) {
          const sameBinding = row.clerk_user_id === clerkUserId
            && row.runtime_slot === (runtimeSlot ?? null)
            && (runtimeSlot === undefined || row.runtime_handle !== null);
          if (sameBinding) return;
          throw new Error('Device code already approved');
        }

        let selectedTarget: DeviceApprovalTarget | null = null;
        if (runtimeSlot) {
          selectedTarget = config.resolveApprovalTarget
            ? await config.resolveApprovalTarget(trx, { clerkUserId, runtimeSlot })
            : null;
          if (!selectedTarget || selectedTarget.runtimeSlot !== runtimeSlot) {
            throw new DeviceApprovalError();
          }
        }

        const updated = await trx.executor
          .updateTable('device_codes')
          .set({
            clerk_user_id: clerkUserId,
            runtime_slot: runtimeSlot ?? null,
            runtime_handle: selectedTarget?.handle ?? null,
            approved_via_clerk: approvalSource === 'clerk',
          })
          .where('user_code', '=', normalized)
          .where('clerk_user_id', 'is', null)
          .where('denied_at', 'is', null)
          .returning(['clerk_user_id', 'runtime_slot', 'runtime_handle'])
          .executeTakeFirst();
        if (updated) return;

        const committed = await trx.executor
          .selectFrom('device_codes')
          .select(['clerk_user_id', 'runtime_slot', 'runtime_handle'])
          .where('user_code', '=', normalized)
          .executeTakeFirst();
        const sameCommittedBinding = committed?.clerk_user_id === clerkUserId
          && committed.runtime_slot === (runtimeSlot ?? null)
          && committed.runtime_handle === (selectedTarget?.handle ?? null);
        if (!sameCommittedBinding) {
          throw new Error('Device code already approved');
        }
      });
    },
  };
}

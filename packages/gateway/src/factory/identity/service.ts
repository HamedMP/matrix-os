/**
 * Employee identity on the coordinator (spec 2730 "Employees"): uploaded
 * avatars (owner computer files plus a public copy on the platform for
 * Slack's `icon_url`, since Slack cannot reach this computer), the Slack
 * persona an employee posts as, and its Linear signature.
 *
 * The platform copy is best effort: an upload that cannot be synced still
 * succeeds here and Slack shows the app icon until a later post retries the
 * sync (at most every 10 minutes per employee).
 */
import { createHash } from "node:crypto";
import { FACTORY_AVATAR_MAX_BYTES, FactoryError, employeeSignature, sniffAvatarType, type FactoryAvatarType, type SignatureStyle } from "@matrix-os/contracts/factory";
import type { EmployeeRow, FactoryRepository } from "../store/repository.js";
import type { FactoryAvatarFiles } from "./avatar-files.js";
import type { FactoryIdentityPlatform } from "./platform-client.js";

export const AVATAR_RESYNC_INTERVAL_MS = 10 * 60 * 1000;
const RESYNC_MAX = 256;
/** Employees with an avatar change in flight; beyond this, new changes are refused rather than queued. */
const AVATAR_LOCKS_MAX = 256;
/** Changes queued or running for one employee; beyond this, new changes are refused so queued image bytes stay bounded. */
export const AVATAR_PENDING_PER_EMPLOYEE_MAX = 4;
const SLACK_USERNAME_MAX = 80;

/**
 * The name Slack accepts as a post's `username` (the platform refuses line
 * breaks, tabs and angle brackets); null when nothing printable is left.
 */
export function slackUsername(name: string): string | null {
  const cleaned = name.replace(/[\r\n\t<>]+/g, " ").replace(/\s+/g, " ").trim().slice(0, SLACK_USERNAME_MAX).trim();
  return cleaned.length > 0 ? cleaned : null;
}

export interface SlackPersona {
  username: string;
  iconUrl?: string;
}

export interface EmployeeIdentityService {
  /** Validate (magic bytes, size), store atomically, record it, then copy it to the platform for Slack. */
  uploadAvatar(employeeId: string, bytes: Uint8Array): Promise<EmployeeRow>;
  removeAvatar(employeeId: string): Promise<EmployeeRow>;
  readAvatar(row: EmployeeRow): Promise<{ bytes: Buffer; type: FactoryAvatarType; etag: string } | null>;
  /** The Slack persona for an employee's posts; null for an unknown employee (the bot identity is kept). */
  persona(employeeId: string): Promise<SlackPersona | null>;
  /** "Ada · Engineer"; null for an unknown employee. */
  signature(employeeId: string): Promise<string | null>;
}

export function avatarEtag(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 32);
}

export function createEmployeeIdentityService(options: {
  store: FactoryRepository;
  avatars: FactoryAvatarFiles;
  /** Null without platform settings (local test mode): avatars stay on this computer. */
  platform: FactoryIdentityPlatform | null;
  /** An avatar change was recorded (live event for Control Tower). */
  onChange?: (row: EmployeeRow) => void;
  now?: () => number;
  log?: (message: string) => void;
}): EmployeeIdentityService {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string) => console.warn(`[factory-identity] ${message}`));
  /** Employee id → last sync attempt, so posts do not retry a failing sync on every message. */
  const attempts = new Map<string, number>();
  /**
   * Employee id → the tail of its avatar changes. Uploads, removals and
   * background syncs for one employee run one at a time through completion,
   * so overlapping changes cannot delete each other's files. Entries leave
   * the map when their last change settles.
   */
  const locks = new Map<string, { tail: Promise<unknown>; pending: number }>();

  function serialized<T>(employeeId: string, task: () => Promise<T>): Promise<T> {
    const previous = locks.get(employeeId);
    if (!previous && locks.size >= AVATAR_LOCKS_MAX) return Promise.reject(new FactoryError("rate_limited", 429));
    if (previous && previous.pending >= AVATAR_PENDING_PER_EMPLOYEE_MAX) return Promise.reject(new FactoryError("rate_limited", 429));
    const run = (previous?.tail ?? Promise.resolve()).then(task, task);
    const tail = run.then(() => undefined, () => undefined);
    const entry = { tail, pending: (previous?.pending ?? 0) + 1 };
    locks.set(employeeId, entry);
    void tail.then(() => {
      const current = locks.get(employeeId);
      if (!current) return;
      current.pending -= 1;
      if (current.tail === tail) locks.delete(employeeId);
    });
    return run;
  }

  async function liveEmployee(employeeId: string): Promise<EmployeeRow> {
    const row = await options.store.getEmployee(employeeId);
    if (!row || row.retired_at) throw new FactoryError("not_found", 404);
    return row;
  }

  async function sync(row: EmployeeRow, bytes: Uint8Array): Promise<EmployeeRow> {
    if (!options.platform || !row.avatar_type || !row.avatar_etag) return row;
    attempts.delete(row.id);
    while (attempts.size >= RESYNC_MAX) attempts.delete(attempts.keys().next().value!);
    attempts.set(row.id, now());
    const result = await options.platform.putAvatar(row.id, row.avatar_type as FactoryAvatarType, bytes);
    if (!result.ok) {
      log("avatar not copied to the platform yet; Slack shows the app icon");
      return row;
    }
    const synced = await options.store.setEmployeeAvatarPublicUrl(row.id, row.avatar_etag, result.url);
    if (synced) options.onChange?.(synced);
    return synced ?? row;
  }

  /**
   * The stored image with an ETag and type taken from the bytes themselves, so an upload that lands
   * between the caller's row read and this file read never pairs new bytes with the old ETag. When a
   * type change removed the file meanwhile, the current row is read once more.
   */
  async function readAvatar(row: EmployeeRow) {
    let current: EmployeeRow | undefined = row;
    for (let attempt = 0; attempt < 2 && current; attempt += 1) {
      if (!current.avatar_type || !current.avatar_etag) return null;
      const bytes = await options.avatars.read(current.id, current.avatar_type as FactoryAvatarType);
      if (bytes) return { bytes, type: sniffAvatarType(bytes) ?? (current.avatar_type as FactoryAvatarType), etag: avatarEtag(bytes) };
      if (attempt === 0) current = await options.store.getEmployee(row.id);
    }
    return null;
  }

  function resyncLater(row: EmployeeRow): void {
    if (!options.platform || row.avatar_public_url || !row.avatar_type) return;
    const last = attempts.get(row.id);
    if (last !== undefined && now() - last < AVATAR_RESYNC_INTERVAL_MS) return;
    // Re-read under the lock: a change that finished meanwhile may have replaced or removed the avatar.
    void serialized(row.id, async () => {
      const current = await options.store.getEmployee(row.id);
      if (!current || current.avatar_public_url || current.avatar_etag !== row.avatar_etag) return;
      const stored = await readAvatar(current);
      if (stored) await sync(current, stored.bytes);
    }).catch((error: unknown) => log(`avatar resync failed: ${error instanceof Error ? error.name : "UnknownError"}`));
  }

  return {
    async uploadAvatar(employeeId, bytes) {
      if (bytes.byteLength === 0) throw new FactoryError("avatar_invalid", 400);
      if (bytes.byteLength > FACTORY_AVATAR_MAX_BYTES) throw new FactoryError("payload_too_large", 413);
      const type = sniffAvatarType(bytes);
      if (!type) throw new FactoryError("avatar_invalid", 400);
      return serialized(employeeId, async () => {
        await liveEmployee(employeeId);
        await options.avatars.write(employeeId, type, bytes);
        const row = await options.store.setEmployeeAvatar(employeeId, { type, etag: avatarEtag(bytes) });
        options.onChange?.(row);
        return sync(row, bytes);
      });
    },
    removeAvatar(employeeId) {
      return serialized(employeeId, async () => {
        await liveEmployee(employeeId);
        const row = await options.store.setEmployeeAvatar(employeeId, null);
        await options.avatars.remove(employeeId);
        attempts.delete(employeeId);
        if (options.platform && !(await options.platform.deleteAvatar(employeeId))) log("platform avatar copy not removed; it is replaced on the next upload");
        options.onChange?.(row);
        return row;
      });
    },
    readAvatar,
    async persona(employeeId) {
      const row = await options.store.getEmployee(employeeId);
      if (!row) return null;
      const username = slackUsername(row.name);
      if (!username) return null;
      resyncLater(row);
      return { username, ...(row.avatar_public_url ? { iconUrl: row.avatar_public_url } : {}) };
    },
    async signature(employeeId) {
      const row = await options.store.getEmployee(employeeId);
      if (!row) return null;
      const roles = await options.store.listEmployeeRoles([row.id]);
      return employeeSignature({
        name: row.name, title: row.title, signatureStyle: row.signature_style as SignatureStyle,
        roles: roles.map((role) => ({ roleId: role.role_id })),
      });
    },
  };
}

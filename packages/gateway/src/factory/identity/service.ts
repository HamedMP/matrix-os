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

  async function readAvatar(row: EmployeeRow) {
    if (!row.avatar_type || !row.avatar_etag) return null;
    const type = row.avatar_type as FactoryAvatarType;
    const bytes = await options.avatars.read(row.id, type);
    return bytes ? { bytes, type, etag: row.avatar_etag } : null;
  }

  function resyncLater(row: EmployeeRow): void {
    if (!options.platform || row.avatar_public_url || !row.avatar_type) return;
    const last = attempts.get(row.id);
    if (last !== undefined && now() - last < AVATAR_RESYNC_INTERVAL_MS) return;
    void (async () => {
      const stored = await readAvatar(row);
      if (stored) await sync(row, stored.bytes);
    })().catch((error: unknown) => log(`avatar resync failed: ${error instanceof Error ? error.name : "UnknownError"}`));
  }

  return {
    async uploadAvatar(employeeId, bytes) {
      if (bytes.byteLength === 0) throw new FactoryError("avatar_invalid", 400);
      if (bytes.byteLength > FACTORY_AVATAR_MAX_BYTES) throw new FactoryError("payload_too_large", 413);
      const type = sniffAvatarType(bytes);
      if (!type) throw new FactoryError("avatar_invalid", 400);
      await liveEmployee(employeeId);
      await options.avatars.write(employeeId, type, bytes);
      const row = await options.store.setEmployeeAvatar(employeeId, { type, etag: avatarEtag(bytes) });
      options.onChange?.(row);
      return sync(row, bytes);
    },
    async removeAvatar(employeeId) {
      await liveEmployee(employeeId);
      const row = await options.store.setEmployeeAvatar(employeeId, null);
      await options.avatars.remove(employeeId);
      attempts.delete(employeeId);
      if (options.platform && !(await options.platform.deleteAvatar(employeeId))) log("platform avatar copy not removed; it is replaced on the next upload");
      options.onChange?.(row);
      return row;
    },
    readAvatar,
    async persona(employeeId) {
      const row = await options.store.getEmployee(employeeId);
      if (!row) return null;
      resyncLater(row);
      return { username: row.name, ...(row.avatar_public_url ? { iconUrl: row.avatar_public_url } : {}) };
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

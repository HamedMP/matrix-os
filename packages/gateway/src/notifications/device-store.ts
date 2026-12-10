import { sql, type ColumnType, type Kysely, type Selectable, type Transaction } from "kysely";
import type {
  NotificationClientFrame, NotificationDevice, NotificationDevicePatch,
  NotificationDevicePermission, NotificationSurface,
} from "@matrix-os/contracts/notifications";
import type { NotificationDatabase } from "./schema.js";

export interface NotificationDevicesTable {
  device_id: string;
  owner_id: string;
  surface: NotificationSurface;
  label: string;
  enabled: ColumnType<boolean, boolean | undefined, boolean>;
  permission: NotificationDevicePermission;
  app_version: string | null;
  last_seen_at: ColumnType<Date, Date, Date>;
}

export async function createNotificationDevicesTable(trx: Transaction<NotificationDatabase>): Promise<void> {
  await sql`
    CREATE TABLE notification_devices (
      device_id text PRIMARY KEY CHECK (device_id ~ '^[A-Za-z0-9_-]{16,64}$'),
      owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
      surface text NOT NULL CHECK (surface IN ('electron','web','mobile')),
      label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
      enabled boolean NOT NULL DEFAULT true,
      permission text NOT NULL CHECK (permission IN ('granted','denied','default')),
      app_version text CHECK (char_length(app_version) <= 40),
      last_seen_at timestamptz NOT NULL DEFAULT now()
    )
  `.execute(trx);
  await sql`CREATE INDEX notification_devices_owner_seen
    ON notification_devices(owner_id, last_seen_at DESC, device_id)`.execute(trx);
}

const MAX_DEVICES = 32;
const DEVICE_RETENTION_MS = 90 * 24 * 60 * 60_000;
const DEVICE_LABELS: Record<NotificationSurface, string> = {
  electron: "Electron Desktop", web: "Web browser", mobile: "Mobile app",
};

function presentDevice(row: Selectable<NotificationDevicesTable>): NotificationDevice {
  return { deviceId: row.device_id, surface: row.surface, label: row.label, enabled: row.enabled,
    permission: row.permission, appVersion: row.app_version, lastSeenAt: row.last_seen_at.toISOString() };
}

export function createNotificationDeviceStore(db: Kysely<NotificationDatabase>, ownerId: string, now = Date.now) {
  async function withDeviceRows<T>(work: (trx: Transaction<NotificationDatabase>) => Promise<T>): Promise<T> {
    return db.transaction().execute(async trx => {
      await sql`SET LOCAL statement_timeout = '4s'`.execute(trx);
      // Serializes retention and capacity eviction across gateways sharing the owner database.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`matrix-notification-devices:${ownerId}`}, 0))`.execute(trx);
      return work(trx);
    });
  }

  return {
    async register(hello: Extract<NotificationClientFrame, { type: "hello" }>) {
      return withDeviceRows(async trx => {
        const { deviceId, surface, appVersion, permission } = hello;
        const seen = new Date(now());
        const row = await trx.insertInto("notification_devices").values({
          device_id: deviceId, owner_id: ownerId, surface, label: DEVICE_LABELS[surface], permission,
          app_version: appVersion, last_seen_at: seen,
        }).onConflict(conflict => conflict.column("device_id").doUpdateSet({
          permission, app_version: appVersion, last_seen_at: seen,
        }).where("notification_devices.owner_id", "=", ownerId)
          .where("notification_devices.surface", "=", surface)).returningAll().executeTakeFirst();
        if (!row) return null;
        const evicted = await trx.deleteFrom("notification_devices").where("owner_id", "=", ownerId)
          .where("device_id", "in", trx.selectFrom("notification_devices").select("device_id")
            .where("owner_id", "=", ownerId).where("device_id", "!=", deviceId)
            .orderBy("last_seen_at", "desc").orderBy("device_id").offset(MAX_DEVICES - 1))
          .returning(["device_id", "last_seen_at"]).execute();
        return { device: presentDevice(row), evicted };
      });
    },
    async list() {
      const rows = await db.selectFrom("notification_devices").selectAll().where("owner_id", "=", ownerId)
        .orderBy("last_seen_at", "desc").orderBy("device_id").limit(MAX_DEVICES).execute();
      return rows.map(presentDevice);
    },
    async patch(deviceId: string, patch: NotificationDevicePatch) {
      const row = await db.updateTable("notification_devices").set(patch)
        .where("owner_id", "=", ownerId).where("device_id", "=", deviceId).returningAll().executeTakeFirst();
      return row && presentDevice(row);
    },
    async sweep(activeDeviceIds: string[]) {
      return withDeviceRows(async trx => {
        const at = now();
        const seen = activeDeviceIds.length
          ? await trx.updateTable("notification_devices").set({ last_seen_at: new Date(at) })
            .where("owner_id", "=", ownerId).where("device_id", "in", activeDeviceIds)
            .where("last_seen_at", "<", new Date(at)).returning(["device_id", "last_seen_at"]).execute()
          : [];
        const evicted = await trx.deleteFrom("notification_devices").where("owner_id", "=", ownerId)
          .where("last_seen_at", "<", new Date(at - DEVICE_RETENTION_MS))
          .returning(["device_id", "last_seen_at"]).execute();
        return { seen, evicted };
      });
    },
  };
}

export type NotificationDeviceStore = ReturnType<typeof createNotificationDeviceStore>;

/**
 * Spec 2795 R-W6: WhatsApp allows free-form pings for 24 h after the person's own message.
 * Fault detected: measuring the window from when the server queued a delayed webhook,
 * which keeps choosing WhatsApp after the real window closed (the ping is then dropped).
 */
import { Kysely, sql } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { whatsappWindowOpen } from "../../packages/platform/src/whatsapp/startup.js";

let db: Kysely<unknown>;
const hour = 3_600_000;
const sent = Date.UTC(2026, 11, 8, 3);

beforeEach(async () => {
  const instance = await KyselyPGlite.create();
  db = new Kysely<unknown>({ dialect: instance.dialect });
  await sql`CREATE TABLE whatsapp_jobs (id text PRIMARY KEY, sender text NOT NULL, created_at bigint NOT NULL, expires_at bigint NOT NULL)`.execute(db);
});
afterEach(async () => { await db.destroy(); });

describe("whatsappWindowOpen (R-W6)", () => {
  it("measures from the person's message time, not from a delayed webhook", async () => {
    // Sent at `sent`, delivered 6 h late: the job expires 24 h after the provider timestamp.
    await sql`INSERT INTO whatsapp_jobs VALUES ('wamid.1', '4915112342210', ${sent + 6 * hour}, ${sent + 24 * hour})`.execute(db);
    const platform = { kysely: db } as never;
    expect(await whatsappWindowOpen(platform, "4915112342210", sent + 23 * hour)).toBe(true);
    expect(await whatsappWindowOpen(platform, "4915112342210", sent + 24 * hour - 5 * 60_000)).toBe(false);
    // Internal jobs (with a colon) never open the window.
    await sql`INSERT INTO whatsapp_jobs VALUES ('connected:1', '4915112342211', ${sent}, ${sent + 24 * hour})`.execute(db);
    expect(await whatsappWindowOpen(platform, "4915112342211", sent + hour)).toBe(false);
  });
});

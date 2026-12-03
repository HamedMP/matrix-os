import type { GoogleWorkspaceService } from "@matrix-os/contracts";
import { expect, it } from "vitest";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

it("expands the existing Google Workspace check for Sheets without invalidating existing grants or breaking previous startup", async () => {
  const { db } = await createTestIntegrationDb();
  const store = db.googleWorkspaceStore!;
  await store.migrate();
  await db.raw(`ALTER TABLE matrix_google_workspace_credentials
    DROP CONSTRAINT matrix_google_workspace_credentials_service_check_v2,
    ADD CONSTRAINT matrix_google_workspace_credentials_service_check_v2 CHECK (service IN ('google_drive', 'google_calendar', 'google_docs'))`, []);
  const owner = (await db.createUser({ clerkId: "user_sheets_migrate", handle: "sheets-migrate", displayName: "Sheets owner",
    email: "owner@example.test", containerId: "container_sheets" })).id;
  const connect = (service: GoogleWorkspaceService) => store.connect({ owner, service, subject: "provider-account",
    email: "owner@example.test", scopes: [], encrypt: () => `encrypted-fixture-${service}` });
  const docs = await connect("google_docs");
  const before = await store.getGrant(owner, "google_docs", docs.id);
  await store.migrate();
  await store.migrate();
  const sheets = await connect("google_sheets");
  expect(await store.getGrant(owner, "google_sheets", sheets.id)).toMatchObject({ status: "active", subject: "provider-account" });
  expect(await store.getGrant(owner, "google_docs", docs.id)).toEqual(before);
  // Earlier Workspace startup recognizes v2 by its stable name.
  const constraint = await db.raw(`SELECT conname FROM pg_constraint WHERE
    conrelid = 'matrix_google_workspace_credentials'::regclass AND contype = 'c'`, []);
  expect(constraint.rows).toEqual([{ conname: "matrix_google_workspace_credentials_service_check_v2" }]);
  await expect(db.raw(`UPDATE matrix_google_workspace_credentials SET service = 'unknown_connector' WHERE connection_id = $1`, [sheets.id])).rejects.toThrow();
});

import { expect, it } from "vitest";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

it("adds Slides to an existing Workspace database without discarding a Sheets grant", async () => {
  const { db } = await createTestIntegrationDb();
  const store = db.googleWorkspaceStore!;
  await store.migrate();
  const owner = (await db.createUser({ clerkId: "user_slides", handle: "slides-owner", displayName: "Slides owner",
    email: "slides-owner@example.test", containerId: "container_slides" })).id;
  await db.raw(`ALTER TABLE matrix_google_workspace_credentials
    DROP CONSTRAINT matrix_google_workspace_credentials_service_check_v2,
    ADD CONSTRAINT matrix_google_workspace_credentials_service_check_v2
      CHECK (service IN ('google_drive', 'google_calendar', 'google_docs', 'google_sheets'))`, []);
  const sheets = await db.connectService({ userId: owner, service: "google_sheets", pipedreamAccountId: "fixture_sheets",
    accountLabel: "Work Sheets", scopes: [] });
  await db.raw(`INSERT INTO matrix_google_workspace_credentials
    (connection_id, user_id, service, subject, encrypted, revision, revoking)
    VALUES ($1, $2, 'google_sheets', 'fixture_sheets_subject', 'encrypted-sheets', gen_random_uuid(), true)`, [sheets.id, owner]);
  const before = await db.raw("SELECT * FROM matrix_google_workspace_credentials WHERE connection_id = $1", [sheets.id]);
  expect(before.rows).toHaveLength(1);

  await store.migrate();
  await store.migrate();
  expect(await db.raw("SELECT * FROM matrix_google_workspace_credentials WHERE connection_id = $1", [sheets.id])).toEqual(before);
  const slides = await store.connect({ owner, service: "google_slides", subject: "fixture_sheets_subject",
    email: "person@example.test", scopes: [], encrypt: () => "encrypted-slides" });
  expect(await store.getGrant(owner, "google_slides", slides.id)).toMatchObject({ status: "active", revoking: false });
});

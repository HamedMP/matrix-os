import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { googleWorkspaceAccountId } from "../../packages/gateway/src/integrations/google-workspace/types.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

it("keeps a Slides grant from a sibling release while widening the Workspace check for Contacts", async () => {
  const { db } = await createTestIntegrationDb();
  const store = db.googleWorkspaceStore!;
  await store.migrate();
  await db.raw(`ALTER TABLE matrix_google_workspace_credentials
    DROP CONSTRAINT matrix_google_workspace_credentials_service_check_v2,
    ADD CONSTRAINT matrix_google_workspace_credentials_service_check_v2
      CHECK (service IN ('google_drive', 'google_calendar', 'google_docs', 'google_sheets', 'google_slides'))`, []);
  const owner = (await db.createUser({ clerkId: "user_contacts_migrate", handle: "contacts-migrate", displayName: "Contacts owner",
    email: "owner@example.test", containerId: "container_contacts" })).id;
  const slides = await db.connectService({ userId: owner, service: "google_slides",
    pipedreamAccountId: "slides-fixture-pending", accountLabel: "Slides account", scopes: [] });
  const matrixAccountId = googleWorkspaceAccountId(slides.id);
  await db.raw("UPDATE connected_services SET pipedream_account_id = $1 WHERE id = $2", [matrixAccountId, slides.id]);
  const subject = "provider-account";
  const revision = randomUUID();
  await db.raw(`INSERT INTO matrix_google_workspace_credentials
    (connection_id, user_id, service, subject, encrypted, revision) VALUES ($1, $2, 'google_slides', $3, $4, $5)`,
    [slides.id, owner, subject, "slides-fixture-encrypted", revision]);

  await store.migrate();
  await store.migrate();
  const contact = await store.connect({ owner, service: "google_contacts", subject,
    email: "owner@example.test", scopes: [], encrypt: () => "contacts-fixture-encrypted" });
  expect(await store.getGrant(owner, "google_contacts", contact.id)).toMatchObject({ status: "active", subject });
  const preserved = await db.raw(`SELECT service, revision, encrypted FROM matrix_google_workspace_credentials WHERE connection_id = $1`, [slides.id]);
  expect(preserved.rows).toEqual([{ service: "google_slides", revision, encrypted: "slides-fixture-encrypted" }]);
  expect(await db.getConnectedService(slides.id)).toMatchObject({ pipedream_account_id: matrixAccountId, status: "active" });
  await expect(db.raw(`UPDATE matrix_google_workspace_credentials SET service = 'unknown_connector' WHERE connection_id = $1`,
    [contact.id])).rejects.toThrow();
});

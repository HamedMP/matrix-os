import { expect, it } from "vitest";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

it("adds Docs to existing Drive and Calendar storage while retaining project isolation and revocation claims", async () => {
  const { db } = await createTestIntegrationDb();
  const store = db.googleWorkspaceStore!;
  await store.migrate();
  const owner = (await db.createUser({ clerkId: "user_docs", handle: "docs-owner", displayName: "Docs owner",
    email: "docs-owner@example.test", containerId: "container_docs" })).id;
  const other = (await db.createUser({ clerkId: "user_other", handle: "docs-other", displayName: "Other owner",
    email: "other@example.test", containerId: "container_other" })).id;

  // Restore the preceding production constraint before creating existing user grants.
  await db.raw(`ALTER TABLE matrix_google_workspace_credentials
    DROP CONSTRAINT IF EXISTS matrix_google_workspace_credentials_service_check_v2,
    DROP CONSTRAINT IF EXISTS matrix_google_workspace_credentials_service_check,
    ADD CONSTRAINT matrix_google_workspace_credentials_service_check CHECK (service IN ('google_drive', 'google_calendar'))`, []);

  const connect = (userId: string, service: "google_docs" | "google_drive" | "google_calendar") => store.connect({
    owner: userId, service, subject: "same-google-subject", email: "person@example.test", scopes: [],
    encrypt: () => `encrypted-fixture-${service}`,
  });
  const calendar = await connect(owner, "google_calendar");
  const drive = await connect(owner, "google_drive");
  const active = await store.getGrant(owner, "google_drive", drive.id);
  const old = await store.getGrant(owner, "google_calendar", calendar.id);
  expect(old).toMatchObject({ status: "active", revoking: false });
  const revision = await store.beginRevoke(owner, "google_calendar", calendar.id, old!.revision);
  expect(revision).toBeTruthy();

  await store.migrate();
  await store.migrate();
  expect(await store.getGrant(owner, "google_drive", drive.id)).toEqual(active);
  expect(await store.getGrant(owner, "google_calendar", calendar.id)).toEqual({ ...old, status: "expired", revoking: true, revision });
  expect(await store.beginRevoke(owner, "google_calendar", calendar.id, revision!)).toBeNull();
  const docs = await connect(owner, "google_docs");
  expect(await store.getGrant(owner, "google_docs", docs.id)).toMatchObject({ revoking: false, status: "active" });
  await expect(connect(other, "google_docs")).rejects.toThrow();
  expect(await db.listConnectedServices(other)).toEqual([]);
  expect(await store.remove(owner, "google_calendar", calendar.id, revision!)).toBe(true);
  expect(await db.getConnectedService(drive.id)).toMatchObject({ status: "active" });
  expect(await db.getConnectedService(docs.id)).toMatchObject({ status: "active" });
});

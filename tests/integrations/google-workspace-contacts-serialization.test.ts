import { expect, it, vi } from "vitest";
import { createGoogleContactsAction, GOOGLE_CONTACTS_SCOPE } from "../../packages/gateway/src/integrations/google-workspace/contacts.js";
import { createGoogleWorkspaceRuntime } from "../../packages/gateway/src/integrations/google-workspace/runtime.js";
import { createTestIntegrationDb } from "./native-integration-db-test-helper.js";

async function setup() {
  const { db } = await createTestIntegrationDb();
  const store = db.googleWorkspaceStore!;
  await store.migrate();
  const owner = (await db.createUser({ clerkId: "user_contacts", handle: "contacts-owner", displayName: "Contacts owner",
    email: "owner@example.test", containerId: "container_contacts" })).id;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<Response>();
  const posted: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    const name = JSON.parse(String(init?.body)).names[0].givenName;
    posted.push(name);
    if (name === "First") {
      started.resolve();
      return release.promise;
    }
    return Response.json({ resourceName: "people/c2" });
  });
  const runtime = () => createGoogleWorkspaceRuntime({
    store, encryptionKey: Buffer.alloc(32, 24), browserOrigin: "https://matrix.example.test", isEnabled: async () => true,
    providers: {
      google_contacts: {
        action: createGoogleContactsAction({ fetcher }),
        oauth: {
          authorize: () => "https://accounts.google.com/",
          exchange: async subject => ({ subject, email: subject + "@example.test", credentials: {
            clientId: "407-contacts.apps.googleusercontent.com", accessToken: "fixture-contacts-access",
            refreshToken: "fixture-contacts-refresh", expiresAt: Date.now() + 3_600_000, scopes: [GOOGLE_CONTACTS_SCOPE],
          } }),
          refresh: async () => { throw new Error("Unexpected refresh"); },
          revoke: async () => undefined,
        },
      },
    },
  });
  const primary = runtime();
  const peer = runtime();
  async function connect(subject: string) {
    const state = new URL(await primary.start(owner, "google_contacts")).searchParams.get("state")!;
    const { proof } = await primary.authorize(owner, state);
    return (await primary.complete(state, proof, subject))!.connection;
  }
  const account = await connect("work");
  const other = await connect("personal");
  const create = (name: string, target = account, signal?: AbortSignal) =>
    (name === "First" ? primary : peer).execute(owner, target, {
      actionId: "create_contact", params: { givenName: name }, signal,
    });
  return { posted, started, release, create, other, db, store, primary, owner, account, connect };
}

it.each([200, 503])("serializes creates across runtimes only for the same Contacts account after HTTP %i", async status => {
  const { posted, started, release, create, other } = await setup();
  const first = create("First");
  await started.promise;
  const second = create("Second");
  const outcomes = Promise.allSettled([first, second]);
  try {
    await create("Other", other);
    expect(posted).toEqual(["First", "Other"]);
  } finally {
    release.resolve(Response.json({ resourceName: "people/c1" }, { status }));
    await outcomes;
  }
  expect(await outcomes).toMatchObject([
    status === 200 ? { status: "fulfilled" } : { status: "rejected", reason: { statusCode: 503 } },
    { status: "fulfilled" },
  ]);
  await create("Third");
  expect(posted).toEqual(["First", "Other", "Second", "Third"]);
});

it("cancels a waiting create without interrupting an admitted one or posting the canceled write later", async () => {
  const { posted, started, release, create, other } = await setup();
  const controller = new AbortController();
  const first = create("First", undefined, controller.signal);
  await started.promise;
  const waiting = create("Canceled", undefined, controller.signal);
  const outcomes = Promise.allSettled([first, waiting]);
  try {
    await create("Other", other);
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    release.resolve(Response.json({ resourceName: "people/c1" }));
    await outcomes;
  }
  await expect(first).resolves.toMatchObject({ data: { resourceName: "people/c1" } });
  await create("Next");
  expect(posted).toEqual(["First", "Other", "Next"]);
});

it("reclaims crashed workers' leases and keeps late cleanup from unlocking another worker", async () => {
  const { db, store } = await setup();
  const release = await store.tryClaimContactCreate("fixture");
  expect(release).toBeTypeOf("function");
  await db.raw("UPDATE matrix_google_contacts_creates SET expires_at=now()-interval '1 second'", []);
  const next = await store.tryClaimContactCreate("fixture");
  expect(next).toBeTypeOf("function");
  await release!();
  await store.sweepConsent(new Date());
  expect(await store.tryClaimContactCreate("fixture")).toBeNull();
  await db.raw("UPDATE matrix_google_contacts_creates SET expires_at=now()-interval '1 second'", []);
  await store.sweepConsent(new Date());
  expect((await db.raw("SELECT claim FROM matrix_google_contacts_creates", [])).rows).toHaveLength(0);
});

it("does not post after a stalled admission and releases the claim for the next caller", async () => {
  const { store, create, posted } = await setup();
  const claim = store.tryClaimContactCreate;
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const delayed = vi.spyOn(store, "tryClaimContactCreate").mockImplementationOnce(async key => {
    const release = await claim(key);
    clock.mockReturnValue(31_000);
    return release;
  });
  try {
    await expect(create("Late")).rejects.toMatchObject({ code: "unavailable" });
  } finally {
    delayed.mockRestore();
    clock.mockRestore();
  }
  await create("Next");
  expect(posted).toEqual(["Next"]);
});

it("holds the same Google subject across relinking and refuses to send stale queued work", async () => {
  const { primary, owner, account, connect, posted, started, release, create, other } = await setup();
  const first = create("First");
  await started.promise;
  const stale = create("Stale");
  const previous = Promise.allSettled([first, stale]);
  let relinked;
  try {
    expect(await primary.revoke(owner, "google_contacts", account.id)).toBe(true);
    const current = await connect("work");
    expect(current.id).not.toBe(account.id);
    relinked = create("New", current);
    await create("Other", other);
    expect(posted).toEqual(["First", "Other"]);
  } finally {
    release.resolve(Response.json({ resourceName: "people/c1" }));
    await previous;
    await relinked;
  }
  expect(await previous).toMatchObject([{ status: "fulfilled" }, { status: "rejected", reason: { code: "consent_required" } }]);
  expect(posted).toEqual(["First", "Other", "New"]);
});

it("preserves a successful create if the database fails during lease cleanup", async () => {
  const { db, create, posted, started, release } = await setup();
  const first = create("First");
  await started.promise;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await db.raw("DROP TABLE matrix_google_contacts_creates", []);
    release.resolve(Response.json({ resourceName: "people/c1" }));
    await expect(first).resolves.toMatchObject({ data: { resourceName: "people/c1" } });
    expect(warn).toHaveBeenCalledWith("[google-workspace] Contact lease cleanup failed", expect.any(String));
    expect(posted).toEqual(["First"]);
  } finally {
    warn.mockRestore();
  }
});

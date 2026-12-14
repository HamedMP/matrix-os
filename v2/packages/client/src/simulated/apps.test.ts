import { ComputerId, type FileEntry } from "@mos/contracts";
import { expect, it } from "vite-plus/test";

import { appsOn, unavailableFiles, webTerminals, type FilesPort } from "../index.ts";
import { createSimulatedClient, freshInstallWorld, type WorldStorage } from "./index.ts";

const here = ComputerId.parse("cmp_this");
const second = ComputerId.parse("cmp_studio");
const offline = ComputerId.parse("cmp_offline");
const seed = {
  ...freshInstallWorld,
  computers: [
    ...freshInstallWorld.computers,
    { id: second, name: "Studio", connection: "relay", reachability: "online", isThisComputer: false },
    { id: offline, name: "Away", connection: "relay", reachability: "offline", isThisComputer: false },
  ] as const,
};

it("lists and opens installed apps on the chosen computer, persisting idempotent install and uninstall", async () => {
  let raw: string | null = null;
  const storage: WorldStorage = {
    read: () => raw,
    write: (value) => {
      raw = value;
    },
  };
  const client = createSimulatedClient({ storage, seed });
  const app = { computerId: second, appId: "notes" };
  const first = await client.apps.install(app);
  expect(first).toMatchObject({ ok: true, value: { id: "notes", computerId: second } });
  expect(await client.apps.install(app)).toEqual(first);
  expect(appsOn(client.snapshot().appInstallations, here).map(({ id }) => id)).toEqual(["notes", "computers"]);
  expect(appsOn(client.snapshot().appInstallations, second)).toHaveLength(1);
  expect(await client.apps.resolve(app)).toEqual({ ok: true, value: { kind: "built-in", id: "notes" } });
  client.apps.markOpened(app);
  const reopened = createSimulatedClient({ storage, seed });
  expect(appsOn(reopened.snapshot().appInstallations, second)[0]?.lastOpenedAt).toMatch(/^\d{4}-/);
  expect(reopened.apps.uninstall(app).ok).toBe(true);
  expect(await reopened.apps.resolve(app)).toEqual({ ok: false, error: "not-found" });
  expect(appsOn(createSimulatedClient({ storage, seed }).snapshot().appInstallations, here)).toHaveLength(2);
});

it("omits unavailable runtimes and leaves an offline target unchanged after a failed install", async () => {
  const client = createSimulatedClient({ storage: null, seed, files: unavailableFiles, terminals: webTerminals });
  expect(client.apps.catalog(here).map(({ id }) => id)).toEqual(["notes", "computers", "settings"]);
  const before = client.snapshot();
  expect(await client.apps.install({ computerId: offline, appId: "settings" })).toEqual({
    ok: false,
    error: "offline",
  });
  expect(await client.apps.install({ computerId: here, appId: "terminal" })).toEqual({
    ok: false,
    error: "unavailable",
  });
  expect(client.snapshot()).toBe(before);
});

it("requires a runnable local HTML entry and resolves it through the sandboxed Files URL", async () => {
  const path = "~/apps/clock";
  const index = `${path}/index.html`;
  const url = `mos-file://media/${"a".repeat(32)}/index.html`;
  const folder: FileEntry = { path, name: "clock", kind: "folder", size: 0, modifiedAt: "2026-12-14T00:00:00Z" };
  let entry: FileEntry = { ...folder, path: index, name: "index.html", kind: "symlink", size: 14, mime: "text/html" };
  const files: FilesPort = {
    ...unavailableFiles,
    availability: "available",
    stat: async (request) => ({ ok: true, value: request.path === index ? entry : folder }),
    mediaUrl: async () => ({ ok: true, value: { url, expiresAt: "2026-12-14T00:05:00Z" } }),
  };
  const client = createSimulatedClient({ storage: null, seed, files });
  expect(await client.apps.installFolder({ computerId: here, path })).toEqual({ ok: false, error: "invalid-folder" });
  expect(await client.apps.installFolder({ computerId: second, path })).toEqual({ ok: false, error: "unavailable" });
  entry = { ...entry, kind: "file" };
  const added = await client.apps.installFolder({ computerId: here, path });
  expect(added).toMatchObject({ ok: true, value: { kind: "folder", path, name: "clock" } });
  if (!added.ok) throw new Error("Folder was not installed");
  expect(await client.apps.installFolder({ computerId: here, path })).toEqual(added);
  expect(await client.apps.resolve({ computerId: here, appId: added.value.id })).toEqual({
    ok: true,
    value: { kind: "folder", url },
  });
});

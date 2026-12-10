// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { runInNewContext } from "node:vm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { KyselyPGlite } from "kysely-pglite";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import People from "../../../../home/apps/brain-people/src/App";
import Chores from "../../../../home/apps/chores/src/App";
import Birthdays from "../../../../home/apps/birthdays/src/App";
import peopleManifest from "../../../../home/apps/brain-people/matrix.json";
import choresManifest from "../../../../home/apps/chores/matrix.json";
import birthdaysManifest from "../../../../home/apps/birthdays/matrix.json";
import type { MatrixOSDb } from "../../../../home/apps/_shared/matrix-os";
import { createAppDb, type AppDb } from "../../../../packages/gateway/src/app-db";
import { createAppRegistry } from "../../../../packages/gateway/src/app-db-registry";
import { createQueryEngine, type QueryEngine } from "../../../../packages/gateway/src/app-db-query";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../../packages/gateway/src/request-principal";
import { registerBridgeDataRoutes } from "../../../../packages/gateway/src/server/bridge-routes";
import { buildBridgeScript } from "../../../../shell/src/lib/os-bridge";
import { prepareBridgeFetchRequest } from "../../../../shell/src/components/app-viewer-bridge-request";
import { readAppBridgeResponse } from "../../../../shell/src/components/app-capability-request";
import { createNativeAppQueryRequester, NativeAppBridge } from "../../../../desktop/src/main/embeds/native-app-bridge";
import { createNativeAppDatabase } from "../../../../desktop/src/shared/native-app-bridge";

const origin = "https://personal-write.test";
const owner = "synthetic-owner";
type PersonalApp = "brain-people" | "chores" | "birthdays";
let gateway: Hono;
let database: AppDb;
let queries: QueryEngine;

beforeEach(async () => {
  const instance = await KyselyPGlite.create();
  const bundle = createAppDb({ dialect: instance.dialect });
  database = bundle.db;
  await database.bootstrap();
  const registry = createAppRegistry(database, bundle.kysely);
  for (const manifest of [peopleManifest, choresManifest, birthdaysManifest]) {
    await registry.register({ slug: manifest.slug, name: manifest.name, tables: manifest.storage.tables });
  }
  queries = createQueryEngine(database);
  gateway = new Hono();
  gateway.use("*", async (context, next) => {
    markAuthContextReady(context);
    if (context.req.header("authorization") === `Bearer ${owner}`) setPlatformVerifiedPrincipal(context, owner);
    await next();
  });
  registerBridgeDataRoutes(gateway, {
    homePath: "/unused", queryEngine: queries, appRegistry: registry, kvStore: null,
    ensureAppProvisioned: async () => {}, broadcast: vi.fn(),
    personalWrites: { env: { NODE_ENV: "production", MATRIX_USER_ID: owner }, broadcastToOwner: vi.fn() },
    queryBodyLimit: bodyLimit({ maxSize: 64 * 1024 }), dataBodyLimit: bodyLimit({ maxSize: 1024 }),
    logUnexpectedJsonParseFailure: vi.fn(),
  });
});

afterEach(async () => {
  cleanup();
  Reflect.deleteProperty(window, "MatrixOS");
  await database?.destroy();
});

function webDatabase(app: PersonalApp): MatrixOSDb {
  class Channel {
    port1 = { close: vi.fn(), onmessage: undefined as ((event: { data: unknown }) => void) | undefined };
    port2 = { reply: (data: unknown) => this.port1.onmessage?.({ data }) };
  }
  const frame = {
    MatrixOS: undefined as { db: MatrixOSDb } | undefined,
    addEventListener: vi.fn(),
    parent: {
      async postMessage(message: { type: string; payload: unknown }, _origin: string, ports: Channel["port2"][]) {
        expect(message.type).toBe("os:bridge-fetch");
        const request = prepareBridgeFetchRequest(app, message.payload);
        const headers = new Headers(request.init.headers);
        headers.set("authorization", `Bearer ${owner}`);
        const response = await gateway.request(request.url, { ...request.init, headers });
        ports[0]!.reply({ ok: response.ok, status: response.status, body: await readAppBridgeResponse(response, request) });
      },
    },
  };
  runInNewContext(buildBridgeScript(app), {
    window: frame, MessageChannel: Channel, setTimeout, clearTimeout, console,
    document: { documentElement: { dataset: {} }, createElement: () => ({}), head: { appendChild: vi.fn() } },
  });
  return frame.MatrixOS!.db;
}

function electronDatabase(app: PersonalApp) {
  const fetchFn: typeof fetch = async (target, init) => gateway.request(String(target), init);
  const originFor = () => origin;
  const bridge = new NativeAppBridge({
    authGeneration: () => 1, generate: vi.fn(), aiRequest: vi.fn(), gatewayRequest: vi.fn(), gatewayOrigin: originFor,
    request: createNativeAppQueryRequester({ getGatewayOrigin: originFor, getToken: () => owner, fetchFn }),
  });
  const sender = { id: 1, url: `${origin}/apps/${app}/` };
  bridge.register(sender.id, app);
  return createNativeAppDatabase(query => bridge.query(sender, query));
}

function attach(db: object) {
  Object.defineProperty(window, "MatrixOS", { configurable: true, value: { db } });
}

it.each([
  { label: "Web", host: webDatabase }, { label: "Electron", host: electronDatabase },
])("merges People through $label with exact owner notes after conflict", async ({ host }) => {
  const person = {
    name: "Sam Reed", relation: null, last_contact_on: null, last_contact_channel: null,
    rhythm_days: null, birthday: null, since: null, notes: " Primary note ",
  };
  const keep = await queries.insert("brain-people", "people", person);
  const duplicate = await queries.insert("brain-people", "people", { ...person, name: "Sam R.", notes: "💚".repeat(2_000) });
  attach(host("brain-people"));
  render(<People />);

  fireEvent.click(await screen.findByRole("button", { name: /Sam Reed$/ }));
  fireEvent.change(await screen.findByLabelText("Same person as…"), { target: { value: duplicate.id } });
  fireEvent.click(screen.getByRole("button", { name: "Merge into Sam" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The combined notes are too long.");
  expect(await queries.find("brain-people", "people")).toHaveLength(2);

  await queries.update("brain-people", "people", duplicate.id, { notes: "  Duplicate note" });
  fireEvent.click(screen.getByRole("button", { name: "Merge into Sam" }));
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("A person changed."));
  fireEvent.change(screen.getByLabelText("Same person as…"), { target: { value: duplicate.id } });
  fireEvent.click(screen.getByRole("button", { name: "Merge into Sam" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: /Sam R\.$/ })).not.toBeInTheDocument());
  expect(await queries.findOne("brain-people", "people", duplicate.id)).toBeNull();
  expect(await queries.findOne("brain-people", "people", keep.id)).toMatchObject({ notes: " Primary note \n  Duplicate note" });
});

async function seedSwap() {
  const bins = await queries.insert("chores", "chores", { name: "Bins", assignee: null, day: 0, weight: 1 });
  const laundry = await queries.insert("chores", "chores", { name: "Laundry", assignee: "Sam", day: 2, weight: 1 });
  const swap = await queries.insert("chores", "swaps", { chore_id: bins.id, with_chore_id: laundry.id, status: "requested" });
  return { swapId: swap.id, chore: { id: bins.id, assignee: null }, withChore: { id: laundry.id, assignee: "Sam" } };
}

it("keeps Electron acceptance terminal after a Web pending card attempts a late decline", async () => {
  const swap = await seedSwap();
  attach(webDatabase("chores"));
  render(<Chores />);
  const decline = await screen.findByRole("button", { name: "Not this week" });
  const otherHost = electronDatabase("chores");
  expect(await otherHost.acceptChoreSwap(swap)).toMatchObject({ ok: true, outcome: "accepted" });
  fireEvent.click(decline);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Not this week" })).not.toBeInTheDocument());
  expect(screen.getByRole("button", { name: "Bins: Sam, mark done" })).toBeVisible();
  expect(await otherHost.acceptChoreSwap(swap)).toEqual({ ok: true, outcome: "already_accepted", swapId: swap.swapId });
  expect(await queries.findOne("chores", "swaps", swap.swapId)).toMatchObject({ status: "accepted" });
});

it("keeps Web decline terminal when Electron accepts a stale pending card", async () => {
  const swap = await seedSwap();
  attach(electronDatabase("chores"));
  render(<Chores />);
  const accept = await screen.findByRole("button", { name: "Swap", exact: true });
  expect(await webDatabase("chores").update("swaps", swap.swapId, { status: "declined" })).toEqual({ ok: true });
  fireEvent.click(accept);
  expect(await screen.findByRole("alert")).toHaveTextContent("The swap changed.");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Swap", exact: true })).not.toBeInTheDocument());
  expect(await queries.findOne("chores", "chores", swap.chore.id)).toMatchObject({ assignee: null });
  expect(await queries.findOne("chores", "chores", swap.withChore.id)).toMatchObject({ assignee: "Sam" });
  expect(await queries.findOne("chores", "swaps", swap.swapId)).toMatchObject({ status: "declined" });
});

it.each([
  { label: "Web", host: webDatabase, peer: electronDatabase },
  { label: "Electron", host: electronDatabase, peer: webDatabase },
])("preserves a conflicting and removed Birthday gift draft through $label", async ({ host, peer }) => {
  const { id } = await queries.insert("birthdays", "dates", {
    name: "Sam Ortiz", kind: "birthday", month: 12, day: 19, gift_ideas: null,
  });
  attach(host("birthdays"));
  render(<Birthdays />);

  const gift = await screen.findByLabelText("Gift idea");
  fireEvent.change(gift, { target: { value: "A pottery class" } });
  const otherHost = peer("birthdays");
  await expect(otherHost.personalWritesAvailable?.()).resolves.toBe(true);
  await expect(otherHost.updateBirthdayGiftIdeas?.({ dateId: id, expected: null, next: ["A chalk bag"] })).resolves
    .toEqual({ ok: true, giftIdeas: ["A chalk bag"] });
  fireEvent.click(screen.getByRole("button", { name: "Add idea" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Gift ideas changed.");
  expect(gift).toHaveValue("A pottery class");
  expect(await screen.findByRole("button", { name: "Remove A chalk bag" })).toBeVisible();
  expect(await queries.findOne("birthdays", "dates", id)).toMatchObject({ gift_ideas: ["A chalk bag"] });
  fireEvent.click(screen.getByRole("button", { name: "Add idea" }));
  await waitFor(() => expect(gift).toHaveValue(""));
  expect(await queries.findOne("birthdays", "dates", id)).toMatchObject({ gift_ideas: ["A chalk bag", "A pottery class"] });

  await expect(otherHost.update("dates", id, { gift_ideas: [] })).rejects.toThrow();
  expect(await queries.findOne("birthdays", "dates", id)).toMatchObject({ gift_ideas: ["A chalk bag", "A pottery class"] });
  fireEvent.change(gift, { target: { value: "A new idea" } });
  await otherHost.delete("dates", id);
  fireEvent.click(screen.getByRole("button", { name: "Add idea" }));
  expect(await screen.findByLabelText("Unsaved gift idea")).toHaveValue("A new idea");
  expect(await queries.findOne("birthdays", "dates", id)).toBeNull();
});

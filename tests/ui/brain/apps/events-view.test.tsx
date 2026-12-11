// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { KyselyPGlite } from "kysely-pglite";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../../../../home/apps/events/src/App";
import eventManifest from "../../../../home/apps/events/matrix.json";
import { todayLocal } from "../../../../home/apps/events/src/model";
import { createAppDb } from "../../../../packages/gateway/src/app-db";
import { createAppRegistry } from "../../../../packages/gateway/src/app-db-registry";
import { createQueryEngine } from "../../../../packages/gateway/src/app-db-query";
import { registerBridgeDataRoutes } from "../../../../packages/gateway/src/server/bridge-routes";

const event = { id: "local-event", title: "Walk", date: todayLocal(), time: "15:00", place: "Park", notes: "" };

function attach(db: Record<string, unknown>) {
  Object.defineProperty(window, "MatrixOS", { configurable: true, value: { db } });
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "MatrixOS");
});

it("keeps the edited event open when storage refuses the save", async () => {
  const update = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
  attach({ find: async () => [event], findOne: async () => ({ ...event, place: "River" }), update });
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: /Walk/ }));
  const form = screen.getByRole("form", { name: "Edit event" });
  fireEvent.change(within(form).getByLabelText("Where"), { target: { value: "River" } });
  const save = within(form).getByRole("button", { name: "Save" });
  await act(async () => { fireEvent.click(save); });
  expect(within(form).getByRole("alert")).toHaveTextContent("Couldn't save this event. Try again.");
  expect(within(form).getByLabelText("Where")).toHaveValue("River");
  await act(async () => { fireEvent.click(save); });
  expect(screen.queryByRole("form", { name: "Edit event" })).not.toBeInTheDocument();
});

it("keeps a removed event's draft despite the real bridge acknowledging a zero-row update", async () => {
  const instance = await KyselyPGlite.create();
  const { db, kysely } = createAppDb({ dialect: instance.dialect });
  try {
    await db.bootstrap();
    const appRegistry = createAppRegistry(db, kysely);
    await appRegistry.register({ slug: eventManifest.slug, name: eventManifest.name, tables: eventManifest.storage.tables });
    const queryEngine = createQueryEngine(db);
    const gateway = new Hono();
    registerBridgeDataRoutes(gateway, {
      homePath: "/unused", queryEngine, appRegistry, kvStore: null, ensureAppProvisioned: async () => {},
      broadcast: vi.fn(), queryBodyLimit: bodyLimit({ maxSize: 64 * 1024 }), dataBodyLimit: bodyLimit({ maxSize: 1024 }),
      logUnexpectedJsonParseFailure: vi.fn(),
    });
    const rpc = async (input: Record<string, unknown>) => {
      const response = await gateway.request("/api/bridge/query", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app: "events", table: "events", ...input }),
      });
      expect(response.status).toBeLessThan(400);
      return response.json();
    };
    const { id } = await rpc({ action: "insert", data: { title: event.title, date: event.date, time: event.time, place: event.place, notes: event.notes } });
    expect(typeof id).toBe("string");
    const update = vi.fn(async (_table: string, requestedId: string, data: unknown) => rpc({ action: "update", id: requestedId, data }));
    attach({
      find: async (_table: string, options: object) => rpc({ action: "find", ...options }),
      findOne: async (_table: string, requestedId: string) => rpc({ action: "findOne", id: requestedId }),
      update,
      insert: async (_table: string, data: unknown) => rpc({ action: "insert", data }),
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Walk/ }));
    const form = screen.getByRole("form", { name: "Edit event" });
    fireEvent.change(within(form).getByLabelText("Where"), { target: { value: "River" } });
    await rpc({ action: "delete", id });
    await act(async () => { fireEvent.click(within(form).getByRole("button", { name: "Save" })); });

    expect(await update.mock.results[0]?.value).toEqual({ ok: true });
    expect(form).toBeVisible();
    expect(within(form).getByLabelText("Where")).toHaveValue("River");
    expect(within(form).getByRole("alert")).toHaveTextContent("This event was removed.");
    await act(async () => { fireEvent.click(within(form).getByRole("button", { name: "Save a copy" })); });
    expect(screen.queryByRole("form", { name: "Edit event" })).not.toBeInTheDocument();
    const saved = await queryEngine.find("events", "events");
    expect(saved).toEqual([expect.objectContaining({ title: "Walk", place: "River" })]);
    expect(saved[0]?.id).not.toBe(id);
  } finally {
    cleanup();
    await db.destroy();
  }
});

it("displays fixture provenance and invites a calendar connection when no write port exists", async () => {
  attach({ find: async () => [event] });
  render(<App sources={{
    upcoming: [
      { ...event, id: "source-event", title: "Dentist", source: "Calendar" },
      { ...event, id: "later-event", title: "Trip to Lisbon", date: "2099-05-14", source: "Mail" },
    ],
    foundInMail: [{ id: "ticket", title: "Lisbon Jazz Trio", date: event.date, detail: "2 tickets" }],
    leaveBy: { time: "09:35", detail: "Dentist at 10:00" },
  }} />);

  expect(await screen.findByRole("heading", { name: "Found in Mail, not in Calendar" })).toBeVisible();
  expect(screen.getByText("Calendar", { exact: true })).toBeVisible();
  expect(screen.getByText(/Lisbon Jazz Trio/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Add to calendar" })).toBeDisabled();
  expect(screen.getByText("Calendar editing is unavailable.")).toBeVisible();
  expect(screen.getByText("Leave by 09:35")).toBeVisible();
  expect(screen.getByText("Trip to Lisbon")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Week" }));
  expect(screen.queryByText("Trip to Lisbon")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "List" }));
  expect(screen.getByText("Trip to Lisbon")).toBeVisible();
});

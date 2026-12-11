// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { KyselyPGlite } from "kysely-pglite";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../../../../home/apps/birthdays/src/App";
import birthdayManifest from "../../../../home/apps/birthdays/matrix.json";
import { createAppDb } from "../../../../packages/gateway/src/app-db";
import { createAppRegistry } from "../../../../packages/gateway/src/app-db-registry";
import { createQueryEngine } from "../../../../packages/gateway/src/app-db-query";
import { registerBridgeDataRoutes } from "../../../../packages/gateway/src/server/bridge-routes";

const birthday = {
  id: "local-date", name: "Sam Ortiz", kind: "birthday", month: 12, day: 19, year: null,
  note: "Housemate", gift_ideas: [], remind_two_weeks: true, remind_two_days: true, remind_on_day: true,
};

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "MatrixOS");
});

it("keeps a gift idea in the editor after a refused write", async () => {
  let date: { gift_ideas: string[] } = birthday;
  const updateBirthdayGiftIdeas = vi.fn().mockResolvedValueOnce({ ok: false, reason: "stale" }).mockImplementationOnce(async ({ next }) => {
    date = { ...date, gift_ideas: next };
    return { ok: true, giftIdeas: next };
  });
  Object.defineProperty(window, "MatrixOS", {
    configurable: true,
    value: { db: { find: async () => [date], personalWritesAvailable: async () => true, updateBirthdayGiftIdeas, update: async () => ({ ok: false }) } },
  });
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: /Sam Ortiz/ }));
  const gift = await screen.findByLabelText("Gift idea");
  fireEvent.change(gift, { target: { value: "A chalk bag" } });
  const form = gift.closest("form")!;
  await act(async () => { fireEvent.submit(form); });
  expect(screen.getByRole("alert")).toHaveTextContent("Gift ideas changed. Review the refreshed list and try again.");
  expect(gift).toHaveValue("A chalk bag");
  expect(screen.queryByRole("button", { name: "Remove A chalk bag" })).not.toBeInTheDocument();
  await act(async () => { fireEvent.submit(form); });
  expect(screen.getByRole("button", { name: "Remove A chalk bag" })).toBeVisible();
  expect(gift).toHaveValue("");
  expect(updateBirthdayGiftIdeas).toHaveBeenLastCalledWith({ dateId: "local-date", expected: [], next: ["A chalk bag"] });
});

it("shows the upcoming date's saved reminder preferences without promising delivery", async () => {
  Object.defineProperty(window, "MatrixOS", {
    configurable: true,
    value: { db: { find: async () => [birthday] } },
  });
  render(<App />);

  const reminders = screen.getByRole("complementary", { name: "Reminders" });
  expect(await within(reminders).findByRole("heading", { name: "Remind me · Sam Ortiz" })).toBeVisible();
  expect(within(reminders).getByRole("switch", { name: "2 weeks before" })).toBeChecked();
  expect(within(reminders).getByText("Reminder delivery is unavailable.")).toBeVisible();
  expect(within(reminders).getByText("Gift idea editing is unavailable.")).toBeVisible();
  expect(within(reminders).queryByRole("button", { name: "Add idea" })).not.toBeInTheDocument();
});

it("keeps an idea visible when the date was removed in another window", async () => {
  let dates = [{ ...birthday, gift_ideas: null }];
  const updateBirthdayGiftIdeas = vi.fn(async () => {
    dates = [];
    return { ok: false, reason: "missing" };
  });
  Object.defineProperty(window, "MatrixOS", {
    configurable: true,
    value: { db: { find: async () => dates, personalWritesAvailable: async () => true, updateBirthdayGiftIdeas,
      update: async () => { dates = []; return { ok: true }; },
    } },
  });
  render(<App />);

  const gift = await screen.findByLabelText("Gift idea");
  fireEvent.change(gift, { target: { value: "A chalk bag" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add idea" })); });

  expect(updateBirthdayGiftIdeas).toHaveBeenCalledExactlyOnceWith({ dateId: birthday.id, expected: null, next: ["A chalk bag"] });
  expect(screen.getByRole("alert")).toHaveTextContent("This date was removed. You can copy your unsaved gift idea.");
  expect(screen.getByLabelText("Unsaved gift idea")).toHaveValue("A chalk bag");
});

it("preserves a committed idea when a second window retries from the refreshed list", async () => {
  let date: { gift_ideas: string[] } = birthday;
  const updateBirthdayGiftIdeas = vi.fn(async ({ expected, next }) => {
    if (JSON.stringify(expected) !== JSON.stringify(date.gift_ideas)) return { ok: false, reason: "stale" };
    date = { ...date, gift_ideas: next };
    return { ok: true, giftIdeas: next };
  });
  const update = vi.fn(async (_table, _id, patch) => {
    date = { ...date, ...patch };
    return { ok: true };
  });
  Object.defineProperty(window, "MatrixOS", {
    configurable: true,
    value: { db: { find: async () => [date], personalWritesAvailable: async () => true, updateBirthdayGiftIdeas, update } },
  });
  const first = within(render(<App />).container);
  const second = within(render(<App />).container);
  const firstGift = await first.findByLabelText("Gift idea");
  const secondGift = await second.findByLabelText("Gift idea");
  fireEvent.change(firstGift, { target: { value: "A chalk bag" } });
  fireEvent.change(secondGift, { target: { value: "A pottery class" } });
  await act(async () => { fireEvent.click(first.getByRole("button", { name: "Add idea" })); });
  await act(async () => { fireEvent.click(second.getByRole("button", { name: "Add idea" })); });

  expect(date.gift_ideas).toEqual(["A chalk bag"]);
  expect(secondGift).toHaveValue("A pottery class");
  expect(second.getByRole("button", { name: "Remove A chalk bag" })).toBeVisible();
  await act(async () => { fireEvent.click(second.getByRole("button", { name: "Add idea" })); });
  expect(date.gift_ideas).toEqual(["A chalk bag", "A pottery class"]);
  expect(update).not.toHaveBeenCalled();
});

it("keeps the typed draft when the stored list contains blank or duplicate legacy entries", async () => {
  const date = { ...birthday, gift_ideas: ["A chalk bag", "", "A chalk bag"] };
  const updateBirthdayGiftIdeas = vi.fn().mockRejectedValue(new Error("Invalid gift list"));
  Object.defineProperty(window, "MatrixOS", {
    configurable: true,
    value: { db: { find: async () => [date], personalWritesAvailable: async () => true, updateBirthdayGiftIdeas } },
  });
  render(<App />);

  const gift = await screen.findByLabelText("Gift idea");
  fireEvent.change(gift, { target: { value: "A pottery class" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add idea" })); });

  expect(screen.getByRole("alert")).toHaveTextContent("This date has blank or duplicate gift ideas. Review the saved ideas before adding another.");
  expect(gift).toHaveValue("A pottery class");
  expect(date.gift_ideas).toEqual(["A chalk bag", "", "A chalk bag"]);
  expect(updateBirthdayGiftIdeas).not.toHaveBeenCalled();
});

it("keeps a removed date's edit open when the real bridge acknowledges a zero-row update", async () => {
  const instance = await KyselyPGlite.create();
  const { db, kysely } = createAppDb({ dialect: instance.dialect });
  try {
    await db.bootstrap();
    const appRegistry = createAppRegistry(db, kysely);
    await appRegistry.register({ slug: birthdayManifest.slug, name: birthdayManifest.name, tables: birthdayManifest.storage.tables });
    const queryEngine = createQueryEngine(db);
    const gateway = new Hono();
    registerBridgeDataRoutes(gateway, {
      homePath: "/unused", queryEngine, appRegistry, kvStore: null, ensureAppProvisioned: async () => {},
      broadcast: vi.fn(), queryBodyLimit: bodyLimit({ maxSize: 64 * 1024 }), dataBodyLimit: bodyLimit({ maxSize: 1024 }),
      logUnexpectedJsonParseFailure: vi.fn(),
    });
    const rpc = async (input: Record<string, unknown>) => {
      const response = await gateway.request("/api/bridge/query", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app: "birthdays", table: "dates", ...input }),
      });
      expect(response.status).toBeLessThan(400);
      return response.json();
    };
    const { id } = await rpc({ action: "insert", data: { name: birthday.name, kind: birthday.kind, month: birthday.month, day: birthday.day } });
    expect(typeof id).toBe("string");
    const update = vi.fn(async (_table: string, requestedId: string, data: unknown) => rpc({ action: "update", id: requestedId, data }));
    Object.defineProperty(window, "MatrixOS", {
      configurable: true,
      value: { db: {
        find: async () => rpc({ action: "find" }),
        findOne: async (_table: string, requestedId: string) => rpc({ action: "findOne", id: requestedId }),
        update,
        insert: async (_table: string, data: unknown) => rpc({ action: "insert", data }),
      } },
    });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "Edit date" });
    fireEvent.change(within(form).getByLabelText("Note"), { target: { value: "Call after lunch" } });
    await rpc({ action: "delete", id });
    await act(async () => { fireEvent.click(within(form).getByRole("button", { name: "Save" })); });

    expect(await update.mock.results[0]?.value).toEqual({ ok: true });
    expect(form).toBeVisible();
    expect(within(form).getByLabelText("Note")).toHaveValue("Call after lunch");
    await act(async () => { fireEvent.click(within(form).getByRole("button", { name: "Save a copy" })); });
    expect(screen.queryByRole("form", { name: "Edit date" })).not.toBeInTheDocument();
    expect(await queryEngine.find("birthdays", "dates")).toEqual([expect.objectContaining({ name: "Sam Ortiz", note: "Call after lunch" })]);
  } finally {
    cleanup();
    await db.destroy();
  }
});

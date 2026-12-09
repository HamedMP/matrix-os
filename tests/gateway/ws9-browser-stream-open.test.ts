import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_OS_OPERATIONS } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS } from "@matrix-os/contracts/public-api";
import { BrowserStreamOpenResponseSchema } from "@matrix-os/contracts/browser-runs";
import { registerBrowserRunOperations } from "../../packages/gateway/src/browser-runs/operations.js";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../packages/gateway/src/public-api/operation-handlers.js";

/**
 * Spec 2787 browser-use §Security architecture: `browser.stream.open` mints the live view's 60 s single-use
 * ticket. Owner session only and never token-reachable: watching shows a signed-in profile.
 */
const principal = { userId: "default", source: "session" } as never;
const owner = { identity: "matrix-owner", binding: "owner" };
const app = { identity: "some-app", binding: "app:abc" };
const TICKET = "A".repeat(43);

let kysely: Kysely<any>;
let registration: ReturnType<typeof registerBrowserRunOperations>;
const viewTicket = vi.fn((_run: { runId: string }) => ({ ticket: TICKET, expiresAt: "2026-12-09T12:01:00.000Z" }));
const lookup = createOperationHandlerLookup({ isEnabled: async (flag) => flag === "browser_agent_runs" });

beforeEach(async () => {
  clearOperationHandlers();
  viewTicket.mockClear();
  kysely = new Kysely<any>({ dialect: (await KyselyPGlite.create()).dialect });
  registration = registerBrowserRunOperations({ kysely: () => kysely, viewTicket });
}, 30_000);

afterEach(async () => {
  clearOperationHandlers();
  await registration.close();
  await kysely.destroy();
});

async function startRun() {
  const store = (await registration.store())!;
  await store.upsertComputer({ computerId: "computer:primary", computerName: "Main computer", windowCap: 2 });
  return (await registration.lifecycle())!.startRun({ computerId: "computer:primary", computerName: "Main computer",
    actor: { kind: "chat_agent", chatId: "c1", turnId: "t1", harness: "codex" }, actorLabel: "codex", title: "Compare", interactive: true });
}

describe("browser.stream.open", () => {
  it("gives the owner a view ticket for an existing run", async () => {
    const run = await startRun();
    const reply = await lookup("browser.stream.open")!(principal, { runId: run.runId }, owner);
    expect(reply).toEqual({ ok: true, result: { ticket: TICKET, expiresAt: "2026-12-09T12:01:00.000Z" } });
    expect(BrowserStreamOpenResponseSchema.parse((reply as { result: unknown }).result)).toBeTruthy();
    expect(viewTicket).toHaveBeenCalledWith(expect.objectContaining({ runId: run.runId, state: run.state }));
  });

  it("refuses apps, and no token can ever be granted it", async () => {
    const run = await startRun();
    expect(await lookup("browser.stream.open")!(principal, { runId: run.runId }, app)).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(PUBLIC_API_BINDINGS["browser.stream.open"].grantableTo).toEqual([]);
    expect(APP_OS_OPERATIONS["browser.stream.open"].scope).toBe("browser.control");
    expect(viewTicket).not.toHaveBeenCalled();
  });

  it("mints nothing for an unknown run, or when the live view isn't wired", async () => {
    expect(await lookup("browser.stream.open")!(principal, { runId: "run_missing" }, owner)).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(viewTicket).not.toHaveBeenCalled();
    clearOperationHandlers();
    await registration.close();
    registration = registerBrowserRunOperations({ kysely: () => kysely });
    const run = await startRun();
    expect(await lookup("browser.stream.open")!(principal, { runId: run.runId }, owner)).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });
});

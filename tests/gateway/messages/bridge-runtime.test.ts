import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessagingKyselyRepository } from "../../../packages/gateway/src/messages/repository.js";
import { MessagingBridgeStore, type MessagingBridgeDatabase } from "../../../packages/gateway/src/messages/bridge-store.js";
import { createMessagingBridgeRuntime, type MessagingBridgeRuntimeOptions } from "../../../packages/gateway/src/messages/bridge-runtime.js";

describe("messaging bridge runtime wiring", () => {
  let kysely: Kysely<MessagingBridgeDatabase>;
  let store: MessagingBridgeStore;
  let homePath: string;

  beforeEach(async () => {
    const pglite = await KyselyPGlite.create();
    kysely = new Kysely<MessagingBridgeDatabase>({ dialect: pglite.dialect });
    await new MessagingKyselyRepository(kysely as never).bootstrap();
    store = new MessagingBridgeStore(kysely);
    await store.bootstrap();
    homePath = mkdtempSync(join(tmpdir(), "bridge-runtime-"));
  });

  afterEach(async () => {
    await kysely.destroy();
    rmSync(homePath, { recursive: true, force: true });
  });

  function options(overrides: Partial<MessagingBridgeRuntimeOptions> = {}): MessagingBridgeRuntimeOptions {
    return {
      platformUrl: "http://platform:9000",
      machineToken: "sync-runtime-token",
      machineId: "machine_1",
      runtimeSlot: "primary",
      handle: "owner",
      runtimeOwnerId: "user_a",
      homePath,
      store,
      broadcast: () => {},
      ...overrides,
    };
  }

  it("asks the platform with this machine's sync token, machine id and runtime slot", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ error: { code: "not_enabled", message: "Not enabled" } }, { status: 403 }));
    const runtime = createMessagingBridgeRuntime(options({ fetchImpl: fetchImpl as unknown as typeof fetch }));
    expect(runtime).not.toBeNull();
    try {
      await expect(runtime!.service.status("user_a")).resolves.toMatchObject({ availability: "not_enabled" });
      expect(fetchImpl).toHaveBeenCalled();
      const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
      expect(init.headers).toMatchObject({
        authorization: "Bearer sync-runtime-token",
        "x-matrix-handle": "owner",
        "x-matrix-machine-id": "machine_1",
        "x-matrix-runtime-slot": "primary",
      });
    } finally {
      await runtime?.close();
    }
  });

  it.each(["machineId", "runtimeSlot", "machineToken"] as const)("stays off without the machine's %s", (missing) => {
    expect(createMessagingBridgeRuntime(options({ [missing]: undefined }))).toBeNull();
  });
});

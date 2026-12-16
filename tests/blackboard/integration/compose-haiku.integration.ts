// Stack B integration test (spec 2797 → Tests that must exist; T064). One
// compose turn on a real model (haiku) through the real kernel path, from
// `POST /api/blackboard/compose` over HTTP to a committed revision whose source
// is a real App OS operation (`apps.list` over a seeded home), started through
// startBlackboard exactly as server.ts starts it, on a real Postgres engine.
//
// Integration lane only (`bun run test:integration`, *.integration.ts). It
// needs ANTHROPIC_API_KEY and is skipped without it, like the other haiku
// suites in this lane.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import { runComposeKernelTurn } from "../../../packages/kernel/src/compose-turn.js";
import { startBlackboard, type BlackboardHandle } from "../../../packages/gateway/src/blackboard/startup.js";
import { blackboardOpsPorts } from "../../../packages/gateway/src/blackboard/ops/ports.js";

const apiKey = process.env.ANTHROPIC_API_KEY;
const HAIKU = "claude-haiku-4-5";
const OWNER = "user_haiku";

function haikuSnapshot(): AiProviderSnapshotV3 {
  const ready = { state: "ready", checkedAt: null, staleAfter: null, action: "none", safeReason: null };
  return {
    active: { providerInstanceId: null, accessSourceId: "owner_anthropic_key", modelId: HAIKU },
    accessSources: [{ ...ready, id: "owner_anthropic_key", eligibleModelIds: [HAIKU] }],
    models: [{ id: HAIKU, vendor: "anthropic", status: "current", capabilities: ["tools"], eligibleAccessSourceIds: ["owner_anthropic_key"] }],
    instances: [],
  } as unknown as AiProviderSnapshotV3;
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

describe.skipIf(!apiKey)("compose on haiku, from POST /compose to a committed revision", () => {
  let server: ServerType;
  let handle: BlackboardHandle | null;
  let kysely: Kysely<any>;
  let home: string;
  let base: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "bb-compose-haiku-"));
    await mkdir(join(home, "apps"), { recursive: true });
    await writeFile(join(home, "apps", "notes.html"), "<html><title>Notes</title></html>");
    await writeFile(join(home, "apps", "budget.html"), "<html><title>Budget</title></html>");
    const pglite = await KyselyPGlite.create();
    kysely = new Kysely<any>({ dialect: pglite.dialect });
    const app = new Hono();
    const { upgradeWebSocket, injectWebSocket } = createNodeWebSocket({ app });
    handle = await startBlackboard({
      app, upgradeWebSocket, kysely, homePath: home, ownerId: undefined,
      getUserId: () => OWNER, getPrincipal: () => ({ userId: OWNER, source: "jwt" }),
      env: { MATRIX_BLACKBOARD: "1" }, ops: blackboardOpsPorts({ homePath: home }),
      compose: {
        providers: { getSnapshot: async () => haikuSnapshot() },
        // The real kernel turn; only the credential comes from the lane's environment instead of the owner's key file.
        run: (input) => runComposeKernelTurn({ deps: input.deps, prompt: input.prompt, model: input.route.modelId, env: { ...process.env, ANTHROPIC_API_KEY: apiKey }, signal: input.signal }),
      },
    });
    const port = await freePort();
    server = serve({ fetch: app.fetch, port });
    injectWebSocket(server);
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await handle?.close();
    await new Promise((resolve) => server?.close(resolve));
    await kysely?.destroy();
    await rm(home, { recursive: true, force: true });
  });

  it("builds a view over apps.list and commits it as a kernel revision", async () => {
    const started = await fetch(`${base}/api/blackboard/compose`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Make a view named Installed apps that lists my installed apps from apps.list in one list block. Commit it." }),
    });
    expect(started.status).toBe(202);
    const { turnId } = await started.json() as { turnId: string };

    let state: { status: string; viewId: string; revision?: number | null; error?: unknown } = { status: "running", viewId: "" };
    const deadline = Date.now() + 90_000;
    while ((state.status === "running") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      state = await (await fetch(`${base}/api/blackboard/compose/${turnId}`)).json() as typeof state;
    }
    expect(state).toMatchObject({ status: "done", revision: 1 });

    const { view } = await (await fetch(`${base}/api/blackboard/views/${state.viewId}`)).json() as { view: { sources: Record<string, { op?: string }> } };
    const source = Object.entries(view.sources).find(([, entry]) => entry.op === "apps.list");
    expect(source).toBeDefined();
    const versions = await kysely.selectFrom("blackboard_view_version").select(["author", "turn_id"]).where("view_id", "=", state.viewId).execute();
    expect(versions).toEqual([{ author: "kernel", turn_id: turnId }]);

    const data = await fetch(`${base}/api/blackboard/views/${state.viewId}/data`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sources: [source![0]] }),
    });
    expect(JSON.stringify(await data.json())).toContain("budget");
  }, 120_000);
});

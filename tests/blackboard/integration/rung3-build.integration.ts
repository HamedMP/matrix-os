// Stack C integration test (spec 2797 → Owner-made blocks; T090). One compose
// turn on a real model (haiku) climbs to rung 3: no built-in block draws a
// radial clock, so the kernel reads the catalog, makes `owner.radial-clock`
// with `blocks_create`, and commits a view that uses it. The block is built
// by the real app build pipeline (`BuildOrchestrator`, `vite build`), started
// through startBlackboard exactly as server.ts starts it, on a real Postgres
// engine, and its bundle is then served by the real app dispatcher, the
// document the host's sandboxed frame loads.
//
// Integration lane only (`bun run test:integration`, *.integration.ts). It
// needs ANTHROPIC_API_KEY and is skipped without it, like the other haiku
// suites. The home lives inside the repository so the block's build resolves
// React and Vite from the workspace toolchain, as a VPS build resolves the
// runtime's; it is removed afterwards.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import { runComposeKernelTurn } from "../../../packages/kernel/src/compose-turn.js";
import { createAppDispatcher } from "../../../packages/gateway/src/app-runtime/dispatcher.js";
import { startBlackboard, type BlackboardHandle } from "../../../packages/gateway/src/blackboard/startup.js";
import { blackboardOpsPorts } from "../../../packages/gateway/src/blackboard/ops/ports.js";

const apiKey = process.env.ANTHROPIC_API_KEY;
const HAIKU = "claude-haiku-4-5";
const OWNER = "user_rung3";
const REPO = resolve(__dirname, "../../..");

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
  return new Promise((done) => {
    const probe = createServer().listen(0, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });
}

describe.skipIf(!apiKey)("rung 3 on haiku: a new owner-made block, built and served for the sandbox", () => {
  let server: ServerType;
  let handle: BlackboardHandle | null;
  let kysely: Kysely<any>;
  let home: string;
  let base: string;
  const path = process.env.PATH;

  beforeAll(async () => {
    process.env.PATH = `${join(REPO, "node_modules", ".bin")}:${path ?? ""}`;
    home = await mkdtemp(join(REPO, "tests", ".rung3-home-"));
    await mkdir(join(home, "apps"), { recursive: true });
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
        run: (input) => runComposeKernelTurn({ deps: input.deps, prompt: input.prompt, model: input.route.modelId, env: { ...process.env, ANTHROPIC_API_KEY: apiKey }, signal: input.signal }),
      },
    });
    app.route("/apps/:slug", createAppDispatcher(home));
    const port = await freePort();
    server = serve({ fetch: app.fetch, port });
    injectWebSocket(server);
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    process.env.PATH = path;
    await handle?.close();
    await new Promise((done) => server?.close(done));
    await kysely?.destroy();
    await rm(home, { recursive: true, force: true });
  });

  it("makes owner.radial-clock through the build pipeline and commits a view that uses it", async () => {
    const started = await fetch(`${base}/api/blackboard/compose`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Make a view named Meeting clock with a radial clock that shows my meetings as arcs around the face. "
          + "No built-in block draws that: read the catalog, then make it with blocks_create as owner.radial-clock, use it in the view and commit.",
      }),
    });
    expect(started.status).toBe(202);
    const { turnId } = await started.json() as { turnId: string };

    let state: { status: string; viewId: string; revision?: number | null } = { status: "running", viewId: "" };
    const deadline = Date.now() + 240_000;
    while (state.status === "running" && Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 2_000));
      state = await (await fetch(`${base}/api/blackboard/compose/${turnId}`)).json() as typeof state;
    }
    expect(state).toMatchObject({ status: "done", revision: 1 });

    const { blocks } = await (await fetch(`${base}/api/blackboard/owner-blocks`)).json() as { blocks: Array<{ type: string; appSlug: string; grants: string[] }> };
    const block = blocks.find((entry) => entry.type.startsWith("owner."));
    expect(block).toBeDefined();
    expect(block!.grants).toEqual([]);
    const bundle = join(home, "apps", block!.appSlug);
    expect(JSON.parse(await readFile(join(bundle, "block.json"), "utf8"))).toMatchObject({ type: block!.type });

    const { view } = await (await fetch(`${base}/api/blackboard/views/${state.viewId}`)).json() as { view: unknown };
    expect(JSON.stringify(view)).toContain(`"${block!.type}"`);

    // The document the host's sandboxed frame loads: the built entry, served like any app.
    const html = await (await fetch(`${base}/apps/${block!.appSlug}/`)).text();
    expect(html).toMatch(/<script type="module"[^>]*src="\.\/assets\/[^"]+\.js"/);
  }, 300_000);
});

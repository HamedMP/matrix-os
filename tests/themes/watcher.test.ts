import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMatrixClient } from "@matrix-os/client";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";

let server: ServerType | null = null;
let home = "";
let close: (() => void) | null = null;
afterEach(async () => {
  close?.();
  unbindPublicApi();
  await new Promise<void>((resolve) => { if (server) server.close(() => resolve()); else resolve(); });
  server = null;
  if (home) await rm(home, { recursive: true, force: true });
});

describe("themes.events", () => {
  // Fault (T4): a dropped theme file only shows after a reload.
  it("tells subscribers within 2 s that a theme file appeared", async () => {
    home = await mkdtemp(join(tmpdir(), "themes-watch-"));
    await mkdir(join(home, "system/themes"), { recursive: true });
    unbindPublicApi();
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
    close = registerPublicApi(app, { env: { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" }, homePath: home, terminal: null, terminalOwnerIds: [] }).close;
    const url: string = await new Promise((resolve) => { server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => resolve(`http://127.0.0.1:${info.port}`)); });
    const client = createMatrixClient({ platformUrl: "", gatewayUrl: url, auth: { kind: "session" } });
    const kinds: string[] = [];
    const sub = client.subscribe<{ kind: string }>("themes.events", { onEvent: (event) => kinds.push(event.kind), resync: async () => undefined });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const started = Date.now();
    await writeFile(join(home, "system/themes/sunset.json"), JSON.stringify({ schemaVersion: 1, id: "sunset", name: "Sunset", base: "light", canvas: "#fbf0e8" }));
    await vi.waitFor(() => expect(kinds).toContain("catalog"), { timeout: 2_000 });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect((await client.themes.list({})).items.some((theme) => theme.id === "file:sunset")).toBe(true);
    sub.close();
  });
});

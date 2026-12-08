import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { createMatrixClient } from "@matrix-os/client";
import { markAuthContextReady } from "../../packages/gateway/src/request-principal";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";

let home = "";
afterEach(async () => { unbindPublicApi(); if (home) await rm(home, { recursive: true, force: true }); });

describe("themes.* through the SDK", () => {
  it("lists, applies and reports conflicts end to end, and answers 503 with the API off", async () => {
    home = await mkdtemp(join(tmpdir(), "themes-ops-"));
    await mkdir(join(home, "system/themes"), { recursive: true });
    await writeFile(join(home, "system/themes/sunset.json"), JSON.stringify({ schemaVersion: 1, id: "sunset", name: "Sunset", base: "light", canvas: "#fbf0e8", accent: "#b4441f" }));
    const gateway = (env: Record<string, string>) => {
      unbindPublicApi();
      const app = new Hono();
      app.use("*", async (c, next) => { markAuthContextReady(c); await next(); });
      registerPublicApi(app, { env, homePath: home, terminal: null, terminalOwnerIds: [] });
      return createMatrixClient({ platformUrl: "", gatewayUrl: "http://gw", auth: { kind: "session" },
        fetch: ((input: RequestInfo | URL, init?: RequestInit) => app.request(String(input).replace("http://gw", ""), init)) as typeof fetch });
    };
    const client = gateway({ NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api" });
    expect((await client.themes.list({})).items.map((t) => t.id)).toContain("file:sunset");
    const applied = await client.themes.apply({ baseRevision: 0, themeId: "file:sunset", accent: "#2563eb" });
    expect(applied).toMatchObject({ themeId: "file:sunset", accent: "#2563eb", revision: 1 });
    await expect(client.themes.apply({ baseRevision: 0, mode: "dark" })).rejects.toMatchObject({ code: "conflict" });
    await expect(client.themes.apply({ baseRevision: 1, themeId: "file:nope" })).rejects.toMatchObject({ code: "not_found" });
    const off = gateway({ NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api", MATRIX_PUBLIC_API: "off" });
    await expect(off.themes.active()).rejects.toMatchObject({ code: "unavailable" });
  });
});

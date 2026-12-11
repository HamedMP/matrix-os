import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_OS_OPERATIONS, APP_OS_SOCKET_PATH, type AppOsOperation } from "@matrix-os/contracts/app-os";
import { isPublicSocketStreamName, PUBLIC_API_BINDINGS } from "@matrix-os/contracts/public-api";
import { buildMergedOpenApiDocument, serializeOpenApi } from "../../packages/gateway/src/public-api/openapi-artifact";

type Doc = { openapi: string; paths: Record<string, Record<string, any>> };
const ARTIFACT = join(__dirname, "../../packages/client/openapi/matrix-os.v1.json");

describe("OpenAPI document", () => {
  const doc = buildMergedOpenApiDocument() as Doc;

  // Fault: the checked-in artifact drifts from the registry, so SDK users and external agents see the wrong API.
  it("matches the checked-in artifact (run `bun scripts/gen-openapi.mjs`)", async () => {
    expect(await readFile(ARTIFACT, "utf8")).toBe(serializeOpenApi(doc));
  });

  /** Calls are POST /api/v1/<op>; streams are GET /api/v1/stream/<op>, the route streams.ts serves (Codex P2). */
  const pathOf = (name: string) => isPublicSocketStreamName(name) ? APP_OS_SOCKET_PATH : (APP_OS_OPERATIONS[name as keyof typeof APP_OS_OPERATIONS] as AppOsOperation).kind === "call"
    ? `/api/v1/${name}` : `/api/v1/stream/${name}`;

  it("does not advertise an SSE GET for bidirectional terminal attach", () => {
    expect(doc.paths["/api/v1/stream/terminal.tab.attach"]).toBeUndefined();
  });

  it("documents terminal filters and resumable SSE frames", () => {
    const operation = doc.paths[pathOf("terminal.events")]!.get;
    expect(operation.parameters.map((p: { name: string }) => p.name)).toEqual(["after", "workspaceId", "tabId"]);
    expect(operation.responses["200"].content["text/event-stream"].schema.oneOf).toHaveLength(3);
  });

  it("has one path per binding and more than zero", () => {
    const expected = Object.keys(PUBLIC_API_BINDINGS).map(pathOf).sort();
    expect(expected.length).toBeGreaterThan(0);
    expect(Object.keys(doc.paths).sort()).toEqual(expected);
  });

  it("documents the strict sidebar-only v2 opt-in on the existing Studio UI calls", () => {
    for (const verb of ["get", "patch", "undo", "reset"]) {
      const post = doc.paths[`/api/v1/studio.ui.${verb}`]!.post;
      const input = post.requestBody.content["application/json"].schema;
      const [legacy, v2] = input.anyOf;
      expect(input.anyOf).toHaveLength(2);
      expect(legacy.properties).not.toHaveProperty("sidebarConfigVersion");
      expect(v2.properties).toMatchObject({ surface: { const: "sidebar" }, sidebarConfigVersion: { const: 2 } });
      expect(v2.required).toContain("sidebarConfigVersion");
      const result = post.responses["200"].content["application/json"].schema.properties.result;
      expect(result.anyOf).toEqual(expect.arrayContaining([
        expect.objectContaining({ properties: expect.objectContaining({ version: expect.objectContaining({ const: 1 }), sections: expect.anything() }) }),
        expect.objectContaining({ properties: expect.objectContaining({ version: expect.objectContaining({ const: 2 }), density: expect.anything(), layout: expect.anything() }) }),
      ]));
    }
  });

  it("describes calls as POST with strict input and streams as server-sent events", () => {
    for (const name of Object.keys(PUBLIC_API_BINDINGS)) {
      const item = doc.paths[pathOf(name)]!;
      const operation = APP_OS_OPERATIONS[name as keyof typeof APP_OS_OPERATIONS] as AppOsOperation;
      if (operation.kind === "call") {
        const input = item.post.requestBody.content["application/json"].schema;
        const variants = input.anyOf ?? [input];
        expect(variants.length, name).toBeGreaterThan(0);
        for (const variant of variants) expect(variant.additionalProperties, name).toBe(false);
        expect(item.post.responses["200"], name).toBeDefined();
        expect(item.post.responses["503"], name).toBeDefined();
      } else if (isPublicSocketStreamName(name)) {
        expect(item["x-matrix-stream"]).toMatchObject({ transport: "websocket", socket: APP_OS_SOCKET_PATH });
        expect(item.get).toBeUndefined();
      } else {
        expect(item.get.responses["200"].content["text/event-stream"], name).toBeDefined();
        expect(item.get.parameters.map((p: { name: string }) => p.name), name).toContain("after");
        if (name === "views.events") expect(item.get["x-matrix-auth"]).toBe("owner-session");
        expect(item["x-matrix-stream"]).toMatchObject({ transport: "sse", path: pathOf(name) });
        expect(item["x-matrix-stream"].socket).toBeUndefined();
        expect(item["x-matrix-stream"].event, name).toBeTypeOf("object");
      }
    }
    expect(doc.openapi).toBe("3.1.0");
  });
});

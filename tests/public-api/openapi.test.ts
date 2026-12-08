import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_OS_OPERATIONS, type AppOsOperation } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS } from "@matrix-os/contracts/public-api";
import { buildMergedOpenApiDocument, serializeOpenApi } from "../../packages/gateway/src/public-api/openapi-artifact";

type Doc = { openapi: string; paths: Record<string, Record<string, any>> };
const ARTIFACT = join(__dirname, "../../packages/client/openapi/matrix-os.v1.json");

describe("OpenAPI document", () => {
  const doc = buildMergedOpenApiDocument() as Doc;

  // Fault: the checked-in artifact drifts from the registry, so SDK users and external agents see the wrong API.
  it("matches the checked-in artifact (run `bun scripts/gen-openapi.mjs`)", async () => {
    expect(await readFile(ARTIFACT, "utf8")).toBe(serializeOpenApi(doc));
  });

  it("has one path per binding and more than zero", () => {
    const expected = Object.keys(PUBLIC_API_BINDINGS).map((name) => `/api/v1/${name}`).sort();
    expect(expected.length).toBeGreaterThan(0);
    expect(Object.keys(doc.paths).sort()).toEqual(expected);
  });

  it("describes calls as POST with strict input and streams as x-matrix-stream", () => {
    for (const name of Object.keys(PUBLIC_API_BINDINGS)) {
      const item = doc.paths[`/api/v1/${name}`]!;
      const operation = APP_OS_OPERATIONS[name as keyof typeof APP_OS_OPERATIONS] as AppOsOperation;
      if (operation.kind === "call") {
        const input = item.post.requestBody.content["application/json"].schema;
        expect(input.additionalProperties, name).toBe(false);
        expect(item.post.responses["200"], name).toBeDefined();
        expect(item.post.responses["503"], name).toBeDefined();
      } else {
        expect(item["x-matrix-stream"].socket, name).toBe("/ws/app-os");
        expect(item["x-matrix-stream"].event, name).toBeTypeOf("object");
      }
    }
    expect(doc.openapi).toBe("3.1.0");
  });
});

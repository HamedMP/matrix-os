#!/usr/bin/env bun
// Writes packages/client/openapi/matrix-os.v1.json from the operation registry (spec 2773 A4).
// Run: bun scripts/gen-openapi.mjs   (tests/public-api/openapi.test.ts fails when the file is stale)
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildMergedOpenApiDocument, serializeOpenApi } from "../packages/gateway/src/public-api/openapi-artifact.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const document = buildMergedOpenApiDocument();
if (Object.keys(document.paths).length === 0) {
  console.error("[gen-openapi] the document has zero paths");
  process.exit(1);
}
await writeFile(join(root, "packages/client/openapi/matrix-os.v1.json"), serializeOpenApi(document));
console.log(`[gen-openapi] wrote ${Object.keys(document.paths).length} paths`);

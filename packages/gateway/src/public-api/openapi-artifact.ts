import { buildOpenApiDocument } from "./openapi.js";

/** The merged gateway + platform document checked in at `packages/client/openapi/matrix-os.v1.json` (spec 2773 A4). */
export function buildMergedOpenApiDocument() {
  const gateway = buildOpenApiDocument({ server: "gateway" });
  const platform = buildOpenApiDocument({ server: "platform" });
  return {
    ...gateway,
    info: { ...gateway.info, title: "Matrix OS API" },
    servers: [
      { url: "https://app.matrix-os.com/vm/{handle}", description: "A Matrix computer (gateway operations)", variables: { handle: { default: "me" } } },
      { url: "https://api.matrix-os.com", description: "The Matrix platform (platform operations)" },
    ],
    paths: { ...gateway.paths, ...platform.paths },
  };
}

/** Compact, one line: the artifact is generated and checked by test, and stays small in diffs. */
export function serializeOpenApi(document: unknown): string {
  return `${JSON.stringify(document)}\n`;
}

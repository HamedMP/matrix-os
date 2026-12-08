import { z } from "zod/v4";
import { APP_OS_OPERATIONS, APP_OS_SOCKET_PATH, type AppOsOperation, type AppOsOperationName } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS, PUBLIC_API_VERSION, type PublicApiBinding } from "@matrix-os/contracts/public-api";

export const PUBLIC_API_PREFIX = "/api/v1";
export const OPENAPI_PATH = `${PUBLIC_API_PREFIX}/openapi.json`;

/** A first-party REST path mounted onto an operation with `defineApiRoute`. */
export interface ExtraApiRoute { operation: AppOsOperationName; method: "get" | "post" | "put" | "patch" | "delete"; path: string }

type JsonSchema = Record<string, unknown>;
const schemaOf = (schema: z.ZodType, io: "input" | "output"): JsonSchema => {
  const json = z.toJSONSchema(schema, { io, unrepresentable: "any", target: "draft-2020-12" }) as JsonSchema;
  delete json.$schema;
  return json;
};

const ERROR_SCHEMA: JsonSchema = {
  type: "object", required: ["ok", "error"],
  properties: {
    ok: { const: false },
    error: { type: "object", required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" } } },
  },
};
const errorResponses = () => Object.fromEntries(["400", "401", "403", "404", "409", "413", "429", "503"].map((status) => [status, {
  description: "Failure with a fixed message", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
}]));

function callOperation(name: AppOsOperationName, binding: PublicApiBinding, operationId: string) {
  const operation: AppOsOperation = APP_OS_OPERATIONS[name];
  if (operation.kind !== "call") throw new Error(`${name} is not a call`);
  return {
    operationId, summary: binding.title, tags: [name.split(".")[0]!],
    "x-matrix-operation": name, "x-matrix-stability": binding.stability, "x-matrix-target": operation.target,
    ...(operation.scope ? { "x-matrix-scope": operation.scope } : {}),
    requestBody: { required: true, content: { "application/json": { schema: schemaOf(operation.input, "input") } } },
    responses: {
      200: {
        description: "Result",
        content: { "application/json": { schema: {
          type: "object", required: ["ok", "result"], properties: { ok: { const: true }, result: schemaOf(operation.output, "output") },
        } } },
      },
      ...errorResponses(),
    },
  };
}

/** OpenAPI 3.1 from the registry and its bindings (spec 2773 A4). Streams are `x-matrix-stream` path items. */
export function buildOpenApiDocument(options: { server: "gateway" | "platform"; extraRoutes?: readonly ExtraApiRoute[] }) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [name, binding] of Object.entries(PUBLIC_API_BINDINGS) as [AppOsOperationName, PublicApiBinding][]) {
    const operation: AppOsOperation = APP_OS_OPERATIONS[name];
    const target = operation.target === "platform" ? "platform" : "gateway";
    if (target !== options.server) continue;
    const path = `${PUBLIC_API_PREFIX}/${name}`;
    if (operation.kind === "call") {
      paths[path] = { post: callOperation(name, binding, name) };
    } else {
      // Codex P2: streams are served as server-sent events at GET /api/v1/stream/<operation>
      // (streams.ts); apps use the App OS socket, which x-matrix-stream still names.
      paths[`${PUBLIC_API_PREFIX}/stream/${name}`] = {
        get: {
          operationId: `stream_${name}`,
          summary: binding.title,
          tags: [name.split(".")[0]],
          "x-matrix-operation": name,
          "x-matrix-stability": binding.stability,
          ...(operation.scope ? { "x-matrix-scope": operation.scope } : {}),
          parameters: [{
            name: "after", in: "query", required: false,
            description: "Cursor of the last event received (<epoch>.<seq>); the stream resends what came after it, or resync_required.",
            schema: { type: "string", maxLength: 64 },
          }],
          responses: {
            200: { description: "Server-sent events, one per event, each with its cursor as the event id", content: { "text/event-stream": { schema: schemaOf(operation.event, "output") } } },
          },
        },
        "x-matrix-stream": {
          operation: name, socket: APP_OS_SOCKET_PATH, stability: binding.stability,
          ...(operation.scope ? { scope: operation.scope } : {}),
          input: schemaOf(operation.input, "input"),
          event: schemaOf(operation.event, "output"),
          ...(operation.send ? { send: schemaOf(operation.send, "input") } : {}),
        },
      };
    }
  }
  for (const route of options.extraRoutes ?? []) {
    const binding = (PUBLIC_API_BINDINGS as Partial<Record<AppOsOperationName, PublicApiBinding>>)[route.operation];
    if (!binding) continue;
    const openApiPath = route.path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
    paths[openApiPath] = { ...paths[openApiPath], [route.method]: callOperation(route.operation, binding, `${route.method}_${route.operation}`) };
  }
  return {
    openapi: "3.1.0",
    info: { title: `Matrix OS ${options.server} API`, version: String(PUBLIC_API_VERSION) },
    jsonSchemaDialect: "https://json-schema.org/draft/2020-12/schema",
    paths,
    components: {
      schemas: { Error: ERROR_SCHEMA },
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
    },
    security: [{ bearer: [] }],
  };
}

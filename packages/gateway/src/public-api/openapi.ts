import { z } from "zod/v4";
import { APP_OS_OPERATIONS, APP_OS_SOCKET_PATH, AppOsClientFrameSchema, AppOsServerFrameSchema, type AppOsOperation, type AppOsOperationName } from "@matrix-os/contracts/app-os";
import { isPublicSocketStreamName, isPublicSseStreamName, PUBLIC_API_BINDINGS, PUBLIC_API_VERSION, PUBLIC_SOCKET_STREAMS, PUBLIC_SSE_ROUTE, PUBLIC_SSE_STREAMS, StreamFrameSchema, type PublicApiBinding } from "@matrix-os/contracts/public-api";

export const PUBLIC_API_PREFIX = "/api/v1";
export const OPENAPI_PATH = `${PUBLIC_API_PREFIX}/openapi.json`;

/** A first-party REST path mounted onto an operation with `defineApiRoute`. */
export interface ExtraApiRoute { operation: AppOsOperationName; method: "get" | "post" | "put" | "patch" | "delete"; path: string }

type JsonSchema = Record<string, unknown>;
const schemaOf = (schema: z.core.$ZodType, io: "input" | "output"): JsonSchema => {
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
      if (isPublicSocketStreamName(name)) {
        const stream = PUBLIC_SOCKET_STREAMS[name];
        paths[APP_OS_SOCKET_PATH] = {
          "x-matrix-stream": {
            operation: name, stability: binding.stability, transport: "websocket", socket: APP_OS_SOCKET_PATH,
            scope: stream.scope,
            input: schemaOf(stream.input, "input"),
            event: schemaOf(stream.event, "output"),
            send: schemaOf(stream.send, "input"),
            clientFrame: schemaOf(AppOsClientFrameSchema, "input"),
            serverFrame: schemaOf(AppOsServerFrameSchema, "output"),
          },
        };
        continue;
      }
      if (!isPublicSseStreamName(name)) continue;
      const stream = PUBLIC_SSE_STREAMS[name];
      const input = schemaOf(stream.input, "input") as { properties: Record<string, JsonSchema>; required?: string[] };
      const streamPath = PUBLIC_API_PREFIX + PUBLIC_SSE_ROUTE.replace(":operation", name);
      paths[streamPath] = {
        get: {
          operationId: `stream_${name}`,
          summary: binding.title,
          tags: [name.split(".")[0]],
          "x-matrix-operation": name,
          "x-matrix-stability": binding.stability,
          ...(!binding.grantableTo.includes("token") ? { "x-matrix-auth": "owner-session" }
            : operation.scope ? { "x-matrix-scope": operation.scope } : {}),
          parameters: Object.entries(input.properties).map(([name, schema]) => ({
            name, in: "query", required: input.required?.includes(name) ?? false, schema,
            ...(name === "after" ? { description: "Cursor of the last event received. The server replays newer events or sends resync_required." } : {}),
          })),
          responses: {
            200: {
              description: "Server-sent events with cursors as event IDs, plus heartbeats",
              content: { "text/event-stream": { schema: schemaOf(StreamFrameSchema(stream.event), "output") } },
            },
            ...errorResponses(),
          },
        },
        "x-matrix-stream": {
          operation: name, stability: binding.stability, transport: "sse", path: streamPath,
          input, event: schemaOf(stream.event, "output"),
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

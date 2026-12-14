import { z } from 'zod/v4';
import { APP_OS_OPERATIONS, type AppOsOperation, type AppOsOperationName } from '@matrix-os/contracts/app-os';
import { PUBLIC_API_BINDINGS, PUBLIC_API_VERSION, type PublicApiBinding } from '@matrix-os/contracts/public-api';

const schemaOf = (schema: z.core.$ZodType, io: 'input' | 'output') => {
  const json = z.toJSONSchema(schema, { io, unrepresentable: 'any', target: 'draft-2020-12' }) as Record<string, unknown>;
  delete json.$schema;
  return json;
};

/** The platform's OpenAPI 3.1 document: `target: "platform"` operations only. */
export function buildPlatformOpenApi() {
  const paths: Record<string, unknown> = {};
  for (const [name, binding] of Object.entries(PUBLIC_API_BINDINGS) as [AppOsOperationName, PublicApiBinding][]) {
    const operation = APP_OS_OPERATIONS[name] as AppOsOperation;
    if (operation.target !== 'platform' || operation.kind !== 'call') continue;
    paths[`/api/v1/${name}`] = { post: {
      operationId: name, summary: binding.title, 'x-matrix-stability': binding.stability,
      ...(operation.scope ? { 'x-matrix-scope': operation.scope } : {}),
      requestBody: { required: true, content: { 'application/json': { schema: schemaOf(operation.input, 'input') } } },
      responses: { 200: { description: 'Result', content: { 'application/json': { schema: {
        type: 'object', properties: { ok: { const: true }, result: schemaOf(operation.output, 'output') },
      } } } } },
    } };
  }
  return { openapi: '3.1.0', info: { title: 'Matrix OS platform API', version: String(PUBLIC_API_VERSION) }, paths };
}

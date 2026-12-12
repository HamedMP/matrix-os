import { RabbitGetResponseSchema, RabbitIdSchema, RabbitListQuerySchema, RabbitListResponseSchema } from "@matrix-os/contracts/rabbits";
import { z } from "zod/v4";

/**
 * Rabbit operations for WS-2's `APP_OS_OPERATIONS` + `PUBLIC_API_BINDINGS`.
 * swarm-stub: APP_OS_OPERATIONS registry from WS-2. Until it lands, routes.ts
 * serves these names at `POST /api/v1/<name>` itself.
 */
export type RabbitScope = "rabbits.read" | "rabbits.write" | "rabbits.admin";
export interface RabbitOperation<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  name: `rabbits.${string}` | `triggers.${string}`;
  scope: RabbitScope;
  /** Read operations: app, view and token. Mutations: token. Human-only: none (FR-16). */
  grantableTo: readonly ("app" | "view" | "token")[];
  input: I;
  output: O;
}

export const RABBIT_OPERATIONS = {
  "rabbits.list": {
    name: "rabbits.list", scope: "rabbits.read", grantableTo: ["app", "view", "token"],
    input: RabbitListQuerySchema, output: RabbitListResponseSchema,
  },
  "rabbits.get": {
    name: "rabbits.get", scope: "rabbits.read", grantableTo: ["app", "view", "token"],
    input: z.object({ rabbitId: RabbitIdSchema }).strict(), output: RabbitGetResponseSchema,
  },
} as const satisfies Record<string, RabbitOperation>;
export type RabbitOperationName = keyof typeof RABBIT_OPERATIONS;

import { z } from "zod/v4";

export const RABBIT_ERROR_CODES = ["invalid_request", "not_found", "conflict", "capacity", "forbidden", "unavailable", "disabled"] as const;
export const RabbitErrorCodeSchema = z.enum(RABBIT_ERROR_CODES);
export type RabbitErrorCode = z.infer<typeof RabbitErrorCodeSchema>;

/** One generic body per code; never Zod issues, provider names, paths or SQL. */
export const RabbitErrorBodySchema = z.object({ code: RabbitErrorCodeSchema, message: z.string().max(200) }).strict();
export type RabbitErrorBody = z.infer<typeof RabbitErrorBodySchema>;

export const RABBIT_ERROR_HTTP: Record<RabbitErrorCode, { status: 400 | 401 | 403 | 404 | 409 | 429 | 503; message: string }> = {
  invalid_request: { status: 400, message: "Check the request and try again." },
  not_found: { status: 404, message: "That rabbit was not found." },
  conflict: { status: 409, message: "This rabbit changed somewhere else." },
  capacity: { status: 429, message: "You have reached the rabbit limit." },
  forbidden: { status: 403, message: "Only you can do that, from your own session." },
  unavailable: { status: 503, message: "Rabbits are temporarily unavailable." },
  disabled: { status: 503, message: "Rabbits are not turned on for this computer." },
};

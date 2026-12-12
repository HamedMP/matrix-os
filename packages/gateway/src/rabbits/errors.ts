import type { Context } from "hono";
import { RABBIT_ERROR_HTTP, type RabbitErrorCode } from "@matrix-os/contracts/rabbits";

/** Typed rabbit failure; `mapRabbitError` is the one mapper to HTTP. */
export class RabbitError extends Error {
  constructor(readonly code: RabbitErrorCode) {
    super(code);
    this.name = "RabbitError";
  }
}

export function rabbitErrorResponse(context: Context, code: RabbitErrorCode): Response {
  const mapped = RABBIT_ERROR_HTTP[code];
  context.header("Cache-Control", "private, no-store");
  return context.json({ code, message: mapped.message }, mapped.status);
}

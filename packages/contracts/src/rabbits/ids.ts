import { z } from "zod/v4";
import { ChatAgentIdSchema } from "#chat-agent-context";

/** A rabbit is a Bot: it keeps the bot id (`bot_…`). */
export const RabbitIdSchema = ChatAgentIdSchema;
export type RabbitId = z.infer<typeof RabbitIdSchema>;

/** The record id of "The rabbit" (FR-40). Not hex, so it never collides with a generated bot id. */
export const MATRIX_RABBIT_ID = "bot_matrixrabbit";

/** FR-37: `@<slug>`, SAFE_SLUG, at most 32 characters, stored without the `@`. */
export const RabbitHandleSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
export type RabbitHandle = z.infer<typeof RabbitHandleSchema>;

/** A Studio computer id (WS-3 `StudioComputerId`); bounded and path-safe. */
export const RABBIT_COMPUTER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const RabbitComputerIdSchema = z.string().regex(RABBIT_COMPUTER_ID_PATTERN);

const RESERVED_HANDLES = new Set(["rabbit", "matrix", "all", "everyone", "here", "channel"]);

/** Derives a handle from a name, unique among `taken`. Total: always returns a valid handle. */
export function deriveRabbitHandle(name: string, taken: ReadonlySet<string>): RabbitHandle {
  const base = name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28).replace(/-+$/g, "") || "rabbit";
  const candidate = (suffix: number) => (suffix === 1 ? base : `${base.slice(0, 32 - String(suffix).length - 1)}-${suffix}`);
  for (let suffix = 1; suffix <= taken.size + 2; suffix += 1) {
    const handle = candidate(suffix);
    if (!taken.has(handle) && !RESERVED_HANDLES.has(handle)) return handle;
  }
  /* c8 ignore next -- pigeonhole: one of taken.size + 2 candidates is free. */
  throw new Error("handle_exhausted");
}

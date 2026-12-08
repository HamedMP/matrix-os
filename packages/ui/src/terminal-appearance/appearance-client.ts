// swarm-stub: terminals.appearance.get|patch from @matrix-os/client (WS-2). The
// transport is injected, so the Studio swaps this for `client.computer(primary)`.
import {
  TerminalAppearanceDocumentSchema,
  type TerminalAppearanceDocument,
  type TerminalAppearancePatch,
} from "@matrix-os/contracts/terminal-appearance";
import { z } from "zod/v4";

export type AppearanceRequest = (path: string, init?: { method?: string; body?: string; signal?: AbortSignal }) => Promise<Response>;

export type AppearanceWriteResult =
  | { kind: "ok"; document: TerminalAppearanceDocument }
  | { kind: "conflict"; latestRevision: number }
  | { kind: "unavailable" };

const ConflictSchema = z.object({ error: z.literal("terminal_appearance_conflict"), latestRevision: z.number().int().min(0) });

export async function fetchTerminalAppearance(request: AppearanceRequest, signal?: AbortSignal): Promise<TerminalAppearanceDocument | null> {
  const response = await request("/api/terminal/appearance", signal ? { signal } : undefined);
  if (!response.ok) return null;
  const parsed = TerminalAppearanceDocumentSchema.safeParse(await response.json());
  return parsed.success ? parsed.data : null;
}

export async function patchTerminalAppearance(
  request: AppearanceRequest,
  input: { baseRevision: number; mutationId: string; patch: TerminalAppearancePatch },
): Promise<AppearanceWriteResult> {
  const response = await request("/api/terminal/appearance", { method: "PATCH", body: JSON.stringify(input) });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch (error: unknown) {
    // A body that is not JSON reads as an unusable answer, never as success.
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (response.status === 409) {
    const conflict = ConflictSchema.safeParse(body);
    return conflict.success ? { kind: "conflict", latestRevision: conflict.data.latestRevision } : { kind: "unavailable" };
  }
  if (!response.ok) return { kind: "unavailable" };
  const parsed = TerminalAppearanceDocumentSchema.safeParse(body);
  return parsed.success ? { kind: "ok", document: parsed.data } : { kind: "unavailable" };
}

// swarm-stub: terminals.themes.* from @matrix-os/client (WS-2); same injected transport as the appearance client.
import { TerminalThemeSchema, type TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { z } from "zod/v4";
import type { AppearanceRequest } from "./appearance-client";

export type TerminalThemeDraft = Omit<TerminalTheme, "id" | "source"> & { source: "user" | "imported" };

const ListSchema = z.object({ themes: z.array(TerminalThemeSchema).max(400) });
const BatchSchema = z.object({
  imported: z.array(TerminalThemeSchema).max(50),
  skipped: z.array(z.object({
    index: z.number().int().min(0).max(49).optional(),
    name: z.string().max(80),
    reason: z.enum(["theme_limit_reached", "invalid"]),
  })).max(50),
});

async function json(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function listTerminalThemes(request: AppearanceRequest, signal?: AbortSignal): Promise<TerminalTheme[] | null> {
  const response = await request("/api/terminal/themes", signal ? { signal } : undefined);
  if (!response.ok) return null;
  const parsed = ListSchema.safeParse(await json(response));
  return parsed.success ? parsed.data.themes : null;
}

export type ThemeBatchResult = z.infer<typeof BatchSchema> | { error: "theme_limit_reached" | "unavailable" | "rate_limited" };

/** Batches of at most 50 (the route's limit); the caller splits bigger imports. */
export async function createTerminalThemes(request: AppearanceRequest, themes: readonly TerminalThemeDraft[]): Promise<ThemeBatchResult> {
  const response = await request("/api/terminal/themes", { method: "POST", body: JSON.stringify({ themes }) });
  const body = await json(response);
  if (response.status === 429) return { error: "rate_limited" };
  const parsed = BatchSchema.safeParse(body);
  if (parsed.success) return parsed.data;
  return { error: response.status === 409 ? "theme_limit_reached" : "unavailable" };
}

export async function updateTerminalTheme(request: AppearanceRequest, id: string, theme: TerminalThemeDraft): Promise<TerminalTheme | null> {
  const response = await request(`/api/terminal/themes/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(theme) });
  if (!response.ok) return null;
  const parsed = TerminalThemeSchema.safeParse(await json(response));
  return parsed.success ? parsed.data : null;
}

export async function removeTerminalTheme(request: AppearanceRequest, id: string): Promise<boolean> {
  const response = await request(`/api/terminal/themes/${encodeURIComponent(id)}`, { method: "DELETE" });
  return response.ok;
}

import { appOsFailure } from "@matrix-os/contracts/app-os";
import { registerOperationHandler } from "../public-api/operation-handlers.js";
import { createThemeStore, ThemeAccentRejectedError, ThemeConflictError, ThemeRejectedError } from "./apply.js";
import { listThemes } from "./catalog.js";
import { startThemeWatcher } from "./watcher.js";

/** Serves `themes.*` (spec 2773 B2) from the owner's home. Without a home path every theme op answers `unavailable`. */
export function registerThemeOperations(deps: { homePath: string | null }): { close(): void } {
  const store = deps.homePath ? createThemeStore(deps.homePath) : null;
  // A deleted applied theme falls back to Matrix as soon as the watcher sees it (E7).
  const watcher = deps.homePath ? startThemeWatcher(deps.homePath, { onCatalogChange: () => store!.fallBackIfMissing() }) : null;
  registerOperationHandler("themes.list", async (_principal, input, ctx) => {
    if (!deps.homePath || !await ctx.isEnabled("studio_v2_api")) return appOsFailure("unavailable");
    return { ok: true, result: await listThemes(deps.homePath, input.has ? { has: input.has } : {}) };
  });
  registerOperationHandler("themes.active", async (_principal, _input, ctx) => {
    if (!store || !await ctx.isEnabled("studio_v2_api")) return appOsFailure("unavailable");
    return { ok: true, result: await store.active() };
  });
  registerOperationHandler("themes.apply", async (_principal, input, ctx) => {
    if (!store || !await ctx.isEnabled("studio_v2_api")) return appOsFailure("unavailable");
    try {
      const active = await store.apply({
        baseRevision: input.baseRevision,
        ...(input.themeId !== undefined ? { themeId: input.themeId } : {}),
        ...(input.mode !== undefined ? { mode: input.mode } : {}),
        ...(input.accent !== undefined ? { accent: input.accent } : {}),
      });
      return { ok: true, result: active };
    } catch (error: unknown) {
      if (error instanceof ThemeConflictError) return appOsFailure("conflict");
      if (error instanceof ThemeRejectedError) return appOsFailure("not_found");
      if (error instanceof ThemeAccentRejectedError) return appOsFailure("invalid_request");
      throw error;
    }
  });
  return { close: () => watcher?.close() };
}

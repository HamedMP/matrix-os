import type { Kysely } from "kysely";
import { appOsFailure } from "@matrix-os/contracts/app-os";
import { DEFAULT_VIEW_ID } from "@matrix-os/contracts/view-registry";
import { registerOperationHandler, type OperationCaller } from "../public-api/operation-handlers.js";
import { listViews } from "./registry.js";
import { listInstalledViews } from "./installed.js";
import type { ViewKillListClient } from "./kill-list.js";
import { createViewInstaller, ViewInstallError, type ViewInstallErrorCode } from "./install.js";
import type { AppOsErrorCode } from "@matrix-os/contracts/app-os";

/**
 * Codex P0: an app or view reaches only its own state slots, `view:<its slug>.*`
 * (the ids installed.ts gives its views), never a built-in view's or another
 * app's. Owner sessions and access tokens (scoped by the token) reach any slot.
 */
export function ownsViewSlot(caller: OperationCaller, viewId: string): boolean {
  if (caller.kind === "owner") return true;
  const slug = caller.identity.split("/").at(-1)?.slice(0, 32) ?? "";
  return slug.length > 0 && viewId.startsWith(`view:${slug}.`);
}

const INSTALL_ERRORS: Record<ViewInstallErrorCode, Exclude<AppOsErrorCode, "approval_required">> = {
  invalid: "invalid_request", not_prebuilt: "invalid_request", refused: "denied", conflict: "conflict",
  expired: "not_found", busy: "busy", too_large: "too_large", unavailable: "unavailable",
};
import { ViewSlotConflictError, ViewSlotLimitError, ViewSlotRepository, ViewSlotTooLargeError } from "./slot-repository.js";

/**
 * Serves `views.*` (spec 2773 B1) from the owner database. The repository is
 * created on first use, because the owner database may start after the
 * public API; without it every view operation answers `unavailable`.
 */
export function registerViewOperations(deps: { kysely: () => Kysely<any> | null; homePath?: string | null; killList?: ViewKillListClient }): { close(): Promise<void> } {
  let ready: Promise<ViewSlotRepository> | null = null;
  async function slots(): Promise<ViewSlotRepository | null> {
    const kysely = deps.kysely();
    if (!kysely) return null;
    ready ??= (async () => {
      const repository = new ViewSlotRepository(kysely);
      await repository.bootstrap();
      return repository;
    })().catch((error: unknown) => {
      ready = null;
      throw error;
    });
    return await ready;
  }
  const gated = async (enabled: Promise<boolean>) => (await enabled) ? null : appOsFailure("unavailable");

  registerOperationHandler("views.list", async (principal, _input, ctx) => {
    const off = await gated(ctx.isEnabled("studio_v2_api"));
    if (off) return off;
    const repository = await slots();
    const third = await ctx.isEnabled("studio_v2_third_party_views");
    return { ok: true, result: await listViews({
      disabled: async () => repository ? repository.disabled(principal.userId) : new Set(),
      crashed: async () => repository ? repository.crashed(principal.userId) : new Set(),
      // MATRIX_THIRD_PARTY_VIEWS=off (or the flag off) hides sandboxed views; built-in and first-party ones stay.
      ...(deps.homePath && third ? { installed: () => listInstalledViews(deps.homePath!) } : {}),
      // Only installed views can be killed, so there is nothing to check without them.
      ...(deps.homePath && third && deps.killList ? { killed: () => deps.killList!.killed() } : {}),
    }) };
  });

  registerOperationHandler("views.state.get", async (principal, input, ctx) => {
    const off = await gated(ctx.isEnabled("studio_v2_api"));
    if (off) return off;
    if (!ownsViewSlot(ctx.caller, input.view)) return appOsFailure("denied");
    const repository = await slots();
    if (!repository) return appOsFailure("unavailable");
    return { ok: true, result: await repository.get(principal.userId, input.view) };
  });

  registerOperationHandler("views.state.patch", async (principal, input, ctx) => {
    const off = await gated(ctx.isEnabled("studio_v2_api"));
    if (off) return off;
    if (!ownsViewSlot(ctx.caller, input.view)) return appOsFailure("denied");
    const repository = await slots();
    if (!repository) return appOsFailure("unavailable");
    try {
      return { ok: true, result: { view: input.view, revision: await repository.patch(principal.userId, input.view, input.baseRevision, input.document) } };
    } catch (error: unknown) {
      if (error instanceof ViewSlotConflictError) return appOsFailure("conflict");
      if (error instanceof ViewSlotTooLargeError || error instanceof ViewSlotLimitError) return appOsFailure("too_large");
      throw error;
    }
  });

  registerOperationHandler("views.crash.report", async (principal, input, ctx) => {
    const off = await gated(ctx.isEnabled("studio_v2_api"));
    if (off) return off;
    // Built-ins are the fallback; they are never marked crashed.
    if (input.view === "studio" || input.view === "desktop" || input.view === "canvas") return appOsFailure("invalid_request");
    const repository = await slots();
    if (!repository) return appOsFailure("unavailable");
    try {
      return { ok: true, result: { view: input.view, crashed: await repository.recordCrash(principal.userId, input.view) } };
    } catch (error: unknown) {
      if (error instanceof ViewSlotLimitError) return appOsFailure("too_large");
      throw error;
    }
  });

  for (const [operation, enabled] of [["views.enable", true], ["views.disable", false]] as const) {
    registerOperationHandler(operation, async (principal, input, ctx) => {
      const off = await gated(ctx.isEnabled("studio_v2_api"));
      if (off) return off;
      if (input.view === DEFAULT_VIEW_ID) return enabled ? { ok: true, result: { view: input.view, enabled: true } } : appOsFailure("denied");
      const repository = await slots();
      if (!repository) return appOsFailure("unavailable");
      try { await repository.setEnabled(principal.userId, input.view, enabled); }
      catch (error: unknown) {
        if (error instanceof ViewSlotLimitError) return appOsFailure("too_large");
        throw error;
      }
      return { ok: true, result: { view: input.view, enabled } };
    });
  }

  // B5: prebuilt sandboxed views from Git. MATRIX_THIRD_PARTY_VIEWS=off (or the flag off) refuses installs.
  const installer = deps.homePath ? createViewInstaller({ homePath: deps.homePath }) : null;
  const installGate = async (ctx: { isEnabled(flag: string): Promise<boolean> }) =>
    !installer || !(await ctx.isEnabled("studio_v2_api")) || !(await ctx.isEnabled("studio_v2_third_party_views")) ? appOsFailure("unavailable") : null;
  const installFailure = (error: unknown) => {
    if (error instanceof ViewInstallError) return appOsFailure(INSTALL_ERRORS[error.code]);
    console.warn("[views] install failed", error instanceof Error ? error.name : "UnknownError");
    return appOsFailure("unavailable");
  };
  registerOperationHandler("views.install.preview", async (_principal, input, ctx) => {
    const off = await installGate(ctx as never);
    if (off) return off;
    try { return { ok: true, result: await installer!.preview(input.source) }; }
    catch (error: unknown) { return installFailure(error); }
  });
  registerOperationHandler("views.install.commit", async (_principal, input, ctx) => {
    const off = await installGate(ctx as never);
    if (off) return off;
    try { return { ok: true, result: await installer!.commit(input.previewId, input.scopes) }; }
    catch (error: unknown) { return installFailure(error); }
  });
  registerOperationHandler("views.uninstall", async (_principal, input, ctx) => {
    const off = await installGate(ctx as never);
    if (off) return off;
    try { return { ok: true, result: await installer!.uninstall(input.view) }; }
    catch (error: unknown) { return installFailure(error); }
  });
  registerOperationHandler("views.restore", async (_principal, input, ctx) => {
    const off = await installGate(ctx as never);
    if (off) return off;
    try { return { ok: true, result: await installer!.undo(input.token) }; }
    catch (error: unknown) { return installFailure(error); }
  });
  return { close: async () => { await installer?.close(); } };
}
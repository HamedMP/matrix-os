import { join } from "node:path";
import type { Kysely } from "kysely";
import { appOsFailure } from "@matrix-os/contracts/app-os";
import { DEFAULT_VIEW_ID, INSTALLED_VIEW_ID_PATTERN } from "@matrix-os/contracts/view-registry";
import { registerOperationHandler, type OperationCaller } from "../public-api/operation-handlers.js";
import { listViews } from "./registry.js";
import { resolveInstalledApp } from "../app-os/trust.js";
import { listAppManifestCandidates } from "../app-runtime/app-index.js";
import { declaresView, installedViewId, listInstalledViews } from "./installed.js";
import type { ViewKillListClient } from "./kill-list.js";
import { createViewInstaller, ViewInstallError, type ViewInstallErrorCode } from "./install.js";
import type { AppOsErrorCode } from "@matrix-os/contracts/app-os";
import { ViewSlotConflictError, ViewSlotLimitError, ViewSlotRepository, ViewSlotTooLargeError } from "./slot-repository.js";

/** App OS identities can name nested directories. Authorize from the live manifest and its directory binding. */
async function ownsViewSlot(caller: OperationCaller, viewId: string, homePath?: string | null): Promise<boolean> {
  if (caller.kind === "owner") return true;
  const match = INSTALLED_VIEW_ID_PATTERN.exec(viewId);
  if (!homePath || !match) return false;
  const app = await resolveInstalledApp(homePath, caller.identity);
  return app?.binding === caller.binding && app.manifest.slug === match[1] && declaresView(app.manifest, match[2]!);
}

const INSTALL_ERRORS: Record<ViewInstallErrorCode, Exclude<AppOsErrorCode, "approval_required">> = {
  invalid: "invalid_request", not_prebuilt: "invalid_request", refused: "denied", conflict: "conflict",
  expired: "not_found", busy: "busy", too_large: "too_large", unavailable: "unavailable",
};

/**
 * Serves `views.*` (spec 2773 B1) from the owner database. The repository is
 * created on first use, because the owner database may start after the
 * public API; without it every view operation answers `unavailable`.
 */
export function registerViewOperations(deps: { kysely: () => Kysely<any> | null; homePath?: string | null; killList?: ViewKillListClient }): { close(): Promise<void> } {
  const installer = deps.homePath ? createViewInstaller({ homePath: deps.homePath }) : null;
  let ready: Promise<ViewSlotRepository> | null = null;
  async function slots(ownerId: string): Promise<ViewSlotRepository | null> {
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
    const repository = await ready;
    const homePath = deps.homePath;
    if (homePath) {
      await repository.migrateLegacyIds(ownerId, async () => {
        await installer?.ready();
        const apps = await listAppManifestCandidates(join(homePath, "apps"));
        return (legacyId) => {
          const [, prefix, contribution] = INSTALLED_VIEW_ID_PATTERN.exec(legacyId)!;
          // Count all apps before applying registry limits or deciding whether the contribution still exists.
          const matches = apps.filter((app) => app.slug.startsWith(prefix!));
          const app = matches.length === 1 ? matches[0] : undefined;
          return app && declaresView(app.manifest, contribution!) ? installedViewId(app.slug, contribution!) : null;
        };
      });
    }
    return repository;
  }
  const gated = async (enabled: Promise<boolean>) => (await enabled) ? null : appOsFailure("unavailable");

  registerOperationHandler("views.list", async (principal, _input, ctx) => {
    const off = await gated(ctx.isEnabled("studio_v2_api"));
    if (off) return off;
    const repository = await slots(principal.userId);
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
    if (!await ownsViewSlot(ctx.caller, input.view, deps.homePath)) return appOsFailure("denied");
    const repository = await slots(principal.userId);
    if (!repository) return appOsFailure("unavailable");
    return { ok: true, result: await repository.get(principal.userId, input.view) };
  });

  registerOperationHandler("views.state.patch", async (principal, input, ctx) => {
    const off = await gated(ctx.isEnabled("studio_v2_api"));
    if (off) return off;
    if (!await ownsViewSlot(ctx.caller, input.view, deps.homePath)) return appOsFailure("denied");
    const repository = await slots(principal.userId);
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
    const repository = await slots(principal.userId);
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
      const repository = await slots(principal.userId);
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
  registerOperationHandler("views.install.commit", async (principal, input, ctx) => {
    const off = await installGate(ctx as never);
    if (off) return off;
    try {
      await slots(principal.userId);
      return { ok: true, result: await installer!.commit(input.previewId, input.scopes) };
    } catch (error: unknown) { return installFailure(error); }
  });
  registerOperationHandler("views.uninstall", async (principal, input, ctx) => {
    const off = await installGate(ctx as never);
    if (off) return off;
    try {
      await slots(principal.userId);
      return { ok: true, result: await installer!.uninstall(input.view) };
    } catch (error: unknown) { return installFailure(error); }
  });
  registerOperationHandler("views.restore", async (principal, input, ctx) => {
    const off = await installGate(ctx as never);
    if (off) return off;
    try {
      await slots(principal.userId);
      return { ok: true, result: await installer!.undo(input.token) };
    } catch (error: unknown) { return installFailure(error); }
  });
  return { close: async () => { await installer?.close(); } };
}
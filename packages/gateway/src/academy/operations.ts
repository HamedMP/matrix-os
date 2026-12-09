import { appOsFailure, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import type { AcademyErrorCode } from "@matrix-os/contracts/academy";
import { registerOperationHandler, type OperationContext } from "../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../request-principal.js";
import type { AcademyCertificates } from "./certificates.js";
import { AcademyError } from "./errors.js";
import type { AcademyRuns } from "./runs.js";
import type { AcademyCore } from "./service.js";

export const ACADEMY_FLAG = "studio_v2_academy";
/** A check reads a few files; anything slower than this is answered `unavailable`. */
export const ACADEMY_OPERATION_TIMEOUT_MS = 15_000;

const APP_OS_CODE: Record<AcademyErrorCode, "not_found" | "conflict" | "unavailable" | "denied" | "invalid_request"> = {
  not_found: "not_found", forbidden: "denied", unavailable: "unavailable", invalid_request: "invalid_request", conflict: "conflict",
  worktree_failed: "unavailable", publish_failed: "unavailable",
};

export interface AcademyServices { core: AcademyCore; runs: AcademyRuns; certificates: AcademyCertificates }

class AcademyTimeoutError extends Error {
  constructor() {
    super("academy operation timed out");
    this.name = "AcademyTimeoutError";
  }
}

function withDeadline<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new AcademyTimeoutError()), ACADEMY_OPERATION_TIMEOUT_MS);
    const onAbort = () => reject(new AcademyTimeoutError());
    signal?.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    });
  });
}

/**
 * Serves `academy.*` (public-api/domains/academy.ts) for the one owner of this computer. Gate:
 * `studio_v2_academy` (else `unavailable`) and the owner (else `not_found`); publishing is human-only by its
 * scope (`academy.publish`). Errors become App OS codes; nothing else leaks.
 */
export function registerAcademyOperations(deps: { services: () => Promise<AcademyServices | null>; ownerIds: readonly string[] }): void {
  const owners = [...new Set(deps.ownerIds.map((id) => id.trim()).filter(Boolean))];

  async function run(principal: RequestPrincipal, ctx: OperationContext, operation: (s: AcademyServices) => Promise<unknown>): Promise<AppOsCallReply> {
    try {
      if (!(await ctx.isEnabled(ACADEMY_FLAG))) return appOsFailure("unavailable");
      if (owners.length !== 1) return appOsFailure("unavailable");
      if (owners[0] !== principal.userId) return appOsFailure("not_found");
      const services = await deps.services();
      if (!services) return appOsFailure("unavailable");
      return { ok: true, result: await withDeadline(operation(services), ctx.signal) };
    } catch (error: unknown) {
      if (error instanceof AcademyError) return appOsFailure(APP_OS_CODE[error.code] ?? "unavailable");
      console.warn("[academy] operation failed:", error instanceof Error ? error.name : "unknown_error");
      return appOsFailure("unavailable");
    }
  }

  registerOperationHandler("academy.home", (p, _input, ctx) => run(p, ctx, (s) => s.core.home()));
  registerOperationHandler("academy.profile.get", (p, _input, ctx) => run(p, ctx, (s) => s.core.profile()));
  registerOperationHandler("academy.picks.dismiss", (p, input, ctx) => run(p, ctx, async (s) => { await s.core.dismissPick(input.id); return { dismissed: true as const }; }));
  registerOperationHandler("academy.tracks.list", (p, _input, ctx) => run(p, ctx, async (s) => ({ tracks: await s.core.listTracks() })));
  registerOperationHandler("academy.tracks.get", (p, input, ctx) => run(p, ctx, (s) => s.core.getTrack(input.trackId)));
  registerOperationHandler("academy.lessons.start", (p, input, ctx) => run(p, ctx, async (s) => ({ run: await s.runs.start(input) })));
  registerOperationHandler("academy.runs.check", (p, input, ctx) => run(p, ctx, async (s) => ({ check: await s.runs.check(input.runId) })));
  registerOperationHandler("academy.runs.keep", (p, input, ctx) => run(p, ctx, async (s) => ({ run: await s.runs.keep(input.runId) })));
  registerOperationHandler("academy.runs.discard", (p, input, ctx) => run(p, ctx, async (s) => { await s.runs.discard(input.runId); return { discarded: true as const }; }));
  registerOperationHandler("academy.certificates.list", (p, _input, ctx) => run(p, ctx, async (s) => ({ certificates: await s.certificates.list() })));
  registerOperationHandler("academy.certificates.publish", (p, input, ctx) => run(p, ctx, async (s) => ({ certificate: await s.certificates.publish(input.id) })));
  registerOperationHandler("academy.certificates.unpublish", (p, input, ctx) => run(p, ctx, async (s) => ({ certificate: await s.certificates.unpublish(input.id) })));
  registerOperationHandler("academy.history.sources", (p, _input, ctx) => run(p, ctx, async (s) => ({ sources: await s.core.historySources() })));
  registerOperationHandler("academy.history.status", (p, _input, ctx) => run(p, ctx, (s) => s.core.historyStatus()));
  registerOperationHandler("academy.history.upload", (p, input, ctx) => run(p, ctx, (s) => s.core.historyUpload(input)));
  registerOperationHandler("academy.settings.get", (p, _input, ctx) => run(p, ctx, (s) => s.core.getSettings()));
  registerOperationHandler("academy.settings.put", (p, input, ctx) => run(p, ctx, (s) => s.core.putSettings(input)));
}

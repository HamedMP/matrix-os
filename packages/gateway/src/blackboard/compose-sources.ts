/**
 * `views_sources` (spec 2797 → Kernel tools): the App OS operations a view can
 * read, each with its output shape and up to 3 sample rows, values truncated.
 * Only read operations that need no input and no risky scope are sampled, with
 * a 3 s timeout each. Rows come from the owner's apps (emails, messages, file
 * names), so they reach the model only fenced as untrusted data.
 */
import { APP_OS_OPERATIONS, appOsFailure, isAppOsOperationName, isAppOsRiskyScope, type AppOsScope } from "@matrix-os/contracts/app-os";
import { fenceSourceSamples } from "@matrix-os/kernel";
import type { RequestPrincipal } from "../request-principal.js";
import type { BlackboardOps } from "./ops/index.js";

const SAMPLE_ROWS = 3;
const SAMPLE_TIMEOUT_MS = 3_000;
const MAX_STRING = 80;
const MAX_SAMPLE_CHARS = 600;
const MAX_SAMPLED = 24;
const WRITE_LIKE = /\.(open|send|start|stop|approve|decide|pause|install|insert|update|delete|request|patch|answer)$/;
/** Sampling runs outside any view, so it carries a placeholder view id. */
const SAMPLE_VIEW = "view_00000000";

/** Permissions for sampling: ordinary scopes only, never a risky one. */
export const samplingPermissions = {
  async check(_ownerId: string, _viewId: string, scope: AppOsScope | null) {
    return scope !== null && isAppOsRiskyScope(scope) ? appOsFailure("denied") : null;
  },
};

function truncate(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  if (Array.isArray(value)) return value.slice(0, SAMPLE_ROWS).map((item) => truncate(item, depth + 1));
  if (value && typeof value === "object") {
    if (depth > 3) return "…";
    return Object.fromEntries(Object.entries(value).slice(0, 20).map(([key, item]) => [key, truncate(item, depth + 1)]));
  }
  return value;
}

function sampleable(name: string): boolean {
  if (!isAppOsOperationName(name) || WRITE_LIKE.test(name)) return false;
  const operation = APP_OS_OPERATIONS[name];
  if (operation.kind !== "call" || !operation.shape) return false;
  if (operation.scope !== null && isAppOsRiskyScope(operation.scope)) return false;
  return operation.input.safeParse({}).success;
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

export function createSourceSampler(ops: BlackboardOps) {
  return async (principal: RequestPrincipal) => {
    const names = ops.names().filter((name) => isAppOsOperationName(name)).sort();
    const operations = names.map((name) => {
      const operation = APP_OS_OPERATIONS[name as keyof typeof APP_OS_OPERATIONS];
      return { op: name, kind: operation.kind, shape: operation.shape ?? null, scope: operation.scope };
    });
    const picked = names.filter(sampleable).slice(0, MAX_SAMPLED);
    const samples = await Promise.all(picked.map(async (name) => {
      const reply = await withTimeout(ops.call(name, {}, { principal, viewId: SAMPLE_VIEW }), SAMPLE_TIMEOUT_MS);
      if (!reply || !reply.ok) return [name, null] as const;
      return [name, JSON.stringify(truncate(reply.result)).slice(0, MAX_SAMPLE_CHARS)] as const;
    }));
    return {
      operations,
      samples: fenceSourceSamples(Object.fromEntries(samples.filter(([, rows]) => rows !== null))),
    };
  };
}

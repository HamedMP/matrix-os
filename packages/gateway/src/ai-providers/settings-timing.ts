import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Hono, MiddlewareHandler } from 'hono';

/** Epoch milliseconds correlate same-host browser traces; elapsed time uses the monotonic clock. */
export function registerSettingsGatewayTiming(app: Hono): void {
  if (process.env.NODE_ENV === 'production') return;
  app.get('/api/ai/provider-settings', async (context, next) => {
    const dispatchedAt = Date.now();
    const start = performance.now();
    await next();
    const elapsed = Math.round(performance.now() - start);
    context.header('Server-Timing', `gateway_dispatch;desc="${dispatchedAt}", gateway_headers_ready;desc="${Date.now()}", gateway_total;dur=${elapsed}`, { append: true });
  });
}

const active = new AsyncLocalStorage<string>();
type Stage = 'harness_detection' | 'credential_files' | 'native_catalog' | 'pi_models' | 'opencode_models'
  | 'codex_version' | 'codex_local_identity' | 'matrix_openai_connection' | 'matrix_anthropic_connection'
  | 'subscription_plan' | 'catalog_renewal' | 'saved_configuration' | 'snapshot_projection' | 'managed_funding'
  | 'funding_summary' | 'owner_key_probe' | 'owner_profile_probe' | 'codex_key_probe' | 'canonical_snapshot' | 'runtime_recovery';

function emit(id: string, stage: Stage | 'request' | 'response', ms: number, status?: number) {
  console.info('[settings-timing]', JSON.stringify({ id, stage, ms: Math.round(ms), ...(status !== undefined && { status }) }));
}

export const settingsRequestTiming: MiddlewareHandler = async (c, next) => {
  if (process.env.NODE_ENV === 'production' || c.req.method !== 'GET') return next();
  const id = randomUUID();
  const start = performance.now();
  emit(id, 'request', 0);
  await active.run(id, next);
  const ms = Math.round(performance.now() - start);
  c.header('x-matrix-settings-trace', id);
  c.header('Server-Timing', `settings_total;dur=${ms}`, { append: true });
  emit(id, 'response', ms, c.res.status);
};

/** Fixed stage names and monotonic elapsed times only. Durations of concurrent probes overlap. */
export async function timeSettingsStage<T>(stage: Stage, operation: () => Promise<T>): Promise<T> {
  const id = active.getStore();
  if (!id) return operation();
  const start = performance.now();
  try { return await operation(); } finally { emit(id, stage, performance.now() - start); }
}

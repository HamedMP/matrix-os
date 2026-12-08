import { describe, expect, it } from 'vitest';
import {
  FUNNEL_DASHBOARD, FUNNEL_STEPS, INSIGHTS, SLO_DASHBOARD, readConfig, runSetup,
} from '../../../scripts/observability/setup-posthog-funnel.mjs';

/**
 * Funnel dashboard provisioning (spec 2793 R-FUN-2). Faults detected: a second
 * run creating duplicates, a call without a timeout, an insight counting
 * internal people, a funnel missing a J15 step, and the key leaking into an
 * error message.
 */
function fakePostHog() {
  const store = { dashboards: [] as Array<{ id: number; name: string }>, insights: [] as Array<{ id: number; name: string; body: any }> };
  const calls: Array<{ method: string; url: string; signal: unknown }> = [];
  let id = 1;
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? 'GET', url, signal: init.signal });
    const path = new URL(url).pathname;
    const kind = path.includes('/dashboards/') ? 'dashboards' : 'insights';
    if ((init.method ?? 'GET') === 'GET') {
      const search = new URL(url).searchParams.get('search') ?? '';
      return new Response(JSON.stringify({ results: store[kind].filter((item) => item.name.includes(search)), next: null }));
    }
    const body = JSON.parse(String(init.body));
    const created = { id: id++, name: body.name, body };
    (store[kind] as Array<typeof created>).push(created);
    return new Response(JSON.stringify(created), { status: 201 });
  };
  return { store, calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

const config = { apiKey: 'phx_secret', projectId: '123', apiHost: 'https://eu.posthog.test' };

describe('setup-posthog-funnel', () => {
  it('creates two dashboards and every insight once, and nothing on a second run', async () => {
    const fake = fakePostHog();
    const first = await runSetup(config, { fetch: fake.fetchImpl, log: () => {} });
    expect(first.created).toBe(2 + INSIGHTS.length);
    expect(fake.store.dashboards.map((dashboard) => dashboard.name).sort()).toEqual([FUNNEL_DASHBOARD, SLO_DASHBOARD].sort());
    const second = await runSetup(config, { fetch: fake.fetchImpl, log: () => {} });
    expect(second.created).toBe(0);
    expect(fake.store.insights).toHaveLength(INSIGHTS.length);
    expect(fake.calls.every((call) => call.signal instanceof AbortSignal)).toBe(true);
  });

  it('excludes internal people from every insight and keeps the seven J15 steps', async () => {
    const fake = fakePostHog();
    await runSetup(config, { fetch: fake.fetchImpl, log: () => {} });
    for (const insight of fake.store.insights) {
      expect(insight.body.query.source.properties).toContainEqual({ key: 'matrix_internal', value: ['true'], operator: 'is_not', type: 'person' });
    }
    const bySource = fake.store.insights.find((insight) => insight.name === 'Launch funnel by source')!;
    expect(bySource.body.query.source.series.map((step: { event: string }) => step.event)).toEqual(FUNNEL_STEPS);
    expect(FUNNEL_STEPS).toHaveLength(7);
  });

  it('reports failures by status only and validates config', async () => {
    const failing = (async () => new Response('{"detail":"bad token phx_secret"}', { status: 401 })) as unknown as typeof fetch;
    const error = await runSetup(config, { fetch: failing, log: () => {} }).catch((caught: unknown) => caught as Error);
    expect(error.message).toMatch(/failed with status 401/);
    expect(error.message).not.toContain('phx_secret');
    expect(readConfig({ POSTHOG_PERSONAL_API_KEY: 'phx', POSTHOG_PROJECT_ID: 'abc' })).toBeNull();
  });
});

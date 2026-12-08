import { Script } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coarseIpPrefix } from '@matrix-os/contracts/lifecycle';
import { createTestPlatformDb, destroyTestPlatformDb } from '../native-platform-db-test-helper.js';
import { insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { createOrchestrator } from '../../../packages/platform/src/orchestrator.js';
import { createApp } from '../../../packages/platform/src/main.js';
import { createClerkAuth } from '../../../packages/platform/src/clerk-auth.js';
import { createDenyLimiter, DENY_LIMIT_PER_MINUTE } from '../../../packages/platform/src/lifecycle/device-deny-route.js';
import { cliClientMetadata, pollForToken } from '../../../packages/sync-client/src/auth/oauth.js';
import { formatCliErrorMessage } from '../../../packages/sync-client/src/cli/output.js';

/**
 * Spec 2792 LC-2 (C2), through the real platform routes and PGlite. User
 * outcome: `matrix login` shows the same code in both places, the approval
 * page says what is asking, and Deny makes the CLI stop with "Sign-in
 * denied.". Faults caught: Deny without the CSRF double-submit or a session,
 * a denied code later approved, raw metadata reaching the page unescaped,
 * the full IP shown, and old clients without metadata breaking.
 */
const JWT_SECRET = 'test-secret-at-least-32-characters-long';
const FLAGS = 'studio_v2,studio_v2_lifecycle';
const EDGE_SECRET = 'edge-secret-for-device-deny-tests';

function startApprovalScript(html: string, fetch: (url: string) => Promise<Response>) {
  const element = () => ({
    disabled: false, hidden: false, textContent: '', style: { display: '' }, dataset: {},
    appendChild: vi.fn(), addEventListener: vi.fn(),
  });
  const approve = element();
  const deny = element();
  const form = element();
  const signin = element();
  const status = element();
  const elements: Record<string, ReturnType<typeof element>> = {
    'confirm-button': approve, 'deny-button': deny, 'confirm-area': form,
    'signin-area': signin, 'deny-area': element(), status,
  };
  const mountSignUp = vi.fn();
  const source = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1]).find((body) => body?.includes('async function submitApproval'))!;
  const handlers = new Script(source + '\n;({ submitApproval, submitDenial, continueDeviceOnboarding })')
    .runInNewContext({
      fetch, URL, URLSearchParams, AbortController, console,
      window: {
        location: new URL('https://platform.matrix-os.test/auth/device'),
        setTimeout, clearTimeout, Clerk: { session: { getToken: async () => 'clerk-alice' }, mountSignUp },
      },
      document: {
        addEventListener: vi.fn(), getElementById: (id: string) => elements[id] ?? null,
        createElement: element, querySelector: () => null,
      },
    }) as {
      submitApproval(event: { preventDefault(): void }): Promise<void>;
      submitDenial(): Promise<void>;
      continueDeviceOnboarding(): Promise<void>;
    };
  return { ...handlers, approve, deny, form, signin, status, mountSignUp };
}

describe('device approval: what is asking, and Deny', () => {
  let db: PlatformDB;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    vi.stubEnv('PLATFORM_JWT_SECRET', JWT_SECRET);
    vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'pk_test_device_deny');
    vi.stubEnv('MATRIX_FLAGS', FLAGS);
    vi.stubEnv('EDGE_ROUTER_SECRET', EDGE_SECRET);
    const docker = { listNetworks: vi.fn().mockResolvedValue([{ Name: 'matrixos-net' }]) };
    const clerkAuth = createClerkAuth({
      verifyToken: async (token) => {
        if (token === 'clerk-alice') return { sub: 'user_alice' };
        if (token === 'clerk-bob') return { sub: 'user_bob' };
        throw new Error('invalid clerk token');
      },
    });
    app = createApp({ db, orchestrator: createOrchestrator({ db, docker: docker as never }), clerkAuth });
  });

  afterEach(async () => {
    await app.shutdownStore?.();
    vi.unstubAllEnvs();
    await destroyTestPlatformDb(db);
  });

  async function newCode(client?: unknown, headers: Record<string, string> = { 'x-matrix-edge-secret': EDGE_SECRET }) {
    const res = await app.request('/api/auth/device/code', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.77', ...headers },
      body: JSON.stringify({ clientId: 'matrixos-cli', ...(client === undefined ? {} : { client }) }),
    });
    expect(res.status).toBe(200);
    return await res.json() as { deviceCode: string; userCode: string };
  }

  async function page(userCode: string) {
    const res = await app.request(`/auth/device?user_code=${userCode}`);
    const csrf = (res.headers.get('set-cookie') ?? '').match(/device_csrf=([^;]+)/)![1]!;
    return { html: await res.text(), csrf };
  }

  function deny(userCode: string, csrf: string, extra: { token?: string | null; cookie?: string } = {}) {
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: extra.cookie ?? `device_csrf=${csrf}`,
    };
    if (extra.token !== null) headers.authorization = `Bearer ${extra.token ?? 'clerk-alice'}`;
    return app.request('/auth/device/deny', { method: 'POST', headers, body: new URLSearchParams({ userCode, csrf }).toString() });
  }

  /** `GET /auth/device/details`: the only place the request metadata is served. */
  function details(userCode: string, headers: Record<string, string> = { authorization: 'Bearer clerk-alice' }) {
    return app.request(`/auth/device/details?user_code=${encodeURIComponent(userCode)}`, { headers });
  }

  function poll(deviceCode: string) {
    return app.request('/api/auth/device/token', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceCode, clientId: 'matrixos-cli' }),
    });
  }

  it('never shows a network the caller chose through unverified forwarding headers', async () => {
    const forged = await newCode({ kind: 'cli' }, { 'x-forwarded-for': '198.51.100.9', 'x-real-ip': '198.51.100.9' });
    expect((await (await details(forged.userCode)).json()).ipPrefix).toBeNull();
    const wrongSecret = await newCode({ kind: 'cli' }, { 'x-matrix-edge-secret': 'guess' });
    expect((await (await details(wrongSecret.userCode)).json()).ipPrefix).toBeNull();
  });

  it.each(['approve', 'deny'] as const)('disables both device actions while %s is in flight and lets the owner retry on failure', async (first) => {
    const code = await newCode({ kind: 'cli' });
    const { html } = await page(code.userCode);
    const pending = Promise.withResolvers<Response>();
    const requestStarted = Promise.withResolvers<void>();
    const failed = () => Response.json({ error: 'invalid_user_code' }, { status: 404 });
    const fetch = vi.fn(async (url: string) => {
      if (url.startsWith('/auth/device/details')) return Response.json({});
      if (url.startsWith('/api/auth/computers')) return Response.json({ items: [] });
      if (url === '/api/auth/app-session') return new Response(null, { status: 204 });
      if (fetch.mock.calls.length === 1) {
        requestStarted.resolve();
        return pending.promise;
      }
      return failed();
    });
    const pageScript = startApprovalScript(html, fetch);
    await pageScript.continueDeviceOnboarding();
    fetch.mockClear();
    const actions = {
      approve: () => pageScript.submitApproval({ preventDefault: vi.fn() }),
      deny: () => pageScript.submitDenial(),
    };
    const action = actions[first]();
    try {
      expect(pageScript.approve.disabled).toBe(true);
      expect(pageScript.deny.disabled).toBe(true);
      await requestStarted.promise;
      await actions[first === 'approve' ? 'deny' : 'approve']();
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([`/auth/device/${first}`]);
    } finally {
      pending.resolve(failed());
      await action;
    }
    expect(pageScript.approve.disabled).toBe(false);
    expect(pageScript.deny.disabled).toBe(false);
  });

  it.each([
    ['matrixos-cli', 'matrix login'],
    ['matrix-os-desktop', 'Start sign-in again from Matrix OS'],
  ])('stops before checking computers when an owner reopens a denied %s sign-in', async (clientId, instruction) => {
    const response = await app.request('/api/auth/device/code', {method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({clientId, ...(clientId === 'matrix-os-desktop' ? {redirectUri:'matrixos://auth?status=approved'} : {})})});
    expect(response.status).toBe(200);
    const code = await response.json() as {userCode:string; verificationUri:string};
    const url = new URL(code.verificationUri);
    const prompt = await app.request(url.pathname + url.search);
    const html = await prompt.text();
    const csrf = (prompt.headers.get('set-cookie') ?? '').match(/device_csrf=([^;]+)/)![1]!;
    expect((await deny(code.userCode, csrf)).status).toBe(200);
    const fetch = vi.fn(async (url: string) => url.startsWith('/auth/device/details')
      ? details(code.userCode) : Response.json({ items: [] }));
    const script = startApprovalScript(html, fetch);
    await script.continueDeviceOnboarding();
    expect(script.status.textContent).toContain(instruction);
    expect(script.form.style.display).toBe('none');
    expect(script.approve.disabled).toBe(true);
    await script.submitApproval({ preventDefault: vi.fn() });
    await script.continueDeviceOnboarding();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`/auth/device/details?user_code=${encodeURIComponent(code.userCode)}`]);
  });

  it('recovers the acknowledgment for the original computer after losing the approval response', async () => {
    const runtimeSlot = 'pr-992';
    await insertUserMachine(db, {
      machineId: 'machine_alice_preview', clerkUserId: 'user_alice', handle: runtimeSlot, runtimeSlot,
      provisioningClass: 'preview', status: 'running', provisionedAt: new Date().toISOString(),
    });
    const code = await newCode();
    const { csrf } = await page(code.userCode);
    const approval = await app.request('/auth/device/approve', {
      method: 'POST',
      headers: { authorization: 'Bearer clerk-alice', cookie: `device_csrf=${csrf}` },
      body: new URLSearchParams({ userCode: code.userCode, csrf, runtimeSlot }),
    });
    expect(approval.status).toBe(200);
    const { html } = await page(code.userCode);
    const fetch = vi.fn(async (url: string) => {
      expect(url).toBe(`/auth/device/details?user_code=${encodeURIComponent(code.userCode)}`);
      return details(code.userCode);
    });
    const script = startApprovalScript(html, fetch);
    await script.continueDeviceOnboarding();
    expect(script.status.textContent).toContain('Sign-in approved');
    expect(script.form.style.display).toBe('none');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await db.executor.selectFrom('device_codes').select('runtime_slot')
      .where('device_code', '=', code.deviceCode).executeTakeFirstOrThrow()).toEqual({ runtime_slot: runtimeSlot });
    const otherOwner = { authorization: 'Bearer clerk-bob' };
    const foreign = await details(code.userCode, otherOwner);
    const absent = await details('BCDF-GHJK', otherOwner);
    expect(foreign.status).toBe(absent.status);
    expect(foreign.headers.get('X-Matrix-Device-Request')).toEqual(absent.headers.get('X-Matrix-Device-Request'));
    expect(await foreign.json()).toEqual(await absent.json());
  });

  it('keeps an ambiguous old-server code out of computer setup', async () => {
    const code = await newCode();
    const { html } = await page(code.userCode);
    const fetch = vi.fn(async () => Response.json({ error: 'invalid_user_code' }, { status: 404 }));
    const script = startApprovalScript(html, fetch);
    await script.continueDeviceOnboarding();
    expect(script.status.textContent).toContain('matrix login');
    expect(script.status.textContent).not.toContain('expired');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('shows the successful denial even when details observes the closed code first', async () => {
    const code = await newCode();
    const { html, csrf } = await page(code.userCode);
    const releaseResponse = Promise.withResolvers<void>();
    const denied = Promise.withResolvers<void>();
    const script = startApprovalScript(html, async url => {
      if (url.startsWith('/auth/device/details')) return details(code.userCode);
      expect(url).toBe('/auth/device/deny');
      const response = await deny(code.userCode, csrf);
      expect(response.status).toBe(200);
      denied.resolve();
      await releaseResponse.promise;
      return response;
    });
    const action = script.submitDenial();
    try {
      await denied.promise;
      await script.continueDeviceOnboarding();
    } finally {
      releaseResponse.resolve();
      await action;
    }
    expect(script.status.textContent).toBe('Sign-in denied. Nothing was connected.');
  });

  it('keeps the computer, command, request time and network out of the page anyone can open', async () => {
    const code = await newCode({ kind: 'cli', label: 'matrix run -it codex', hostLabel: 'ava-mbp (work)' });
    const { html } = await page(code.userCode);
    for (const secret of ['ava-mbp', 'matrix run -it codex', '203.0.113', 'Matrix CLI</dd>', new Date().toISOString().slice(0, 10)]) {
      expect(html).not.toContain(secret);
    }
    // The page says nothing about whether the code exists either.
    const unknown = await page('BCDF-GHJK');
    expect(unknown.html.includes('id="deny-area"')).toBe(html.includes('id="deny-area"'));
    // The empty container and Deny are there, hidden, outside the approve form.
    expect(html).toContain('<div id="deny-area" hidden>');
    expect(html).toContain('What is asking to sign in');
    expect(html).toContain('id="deny-button"');
    const form = html.slice(html.indexOf('id="confirm-area"'), html.indexOf('</form>', html.indexOf('id="confirm-area"')));
    expect(form).not.toContain('deny-button');
    expect(html.indexOf('id="deny-area"')).toBeLessThan(html.indexOf('id="confirm-area"'));
  });

  it('serves the request details only to a verified Clerk bearer, uncached', async () => {
    const code = await newCode({ kind: 'cli', label: 'matrix login', hostLabel: 'ava-mbp (work)' });
    const res = await details(code.userCode);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body).toEqual({
      clientKind: 'cli', clientLabel: 'matrix login', hostLabel: 'ava-mbp (work)',
      requestedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/), ipPrefix: '203.0.113.0/24',
    });
    expect(JSON.stringify(body)).not.toContain('203.0.113.77');

    for (const headers of [{}, { authorization: 'Bearer forged' }, { cookie: '__session=clerk-alice' }] as Record<string, string>[]) {
      const refused = await details(code.userCode, headers);
      expect(refused.status).toBe(401);
      expect(refused.headers.get('cache-control')).toBe('no-store');
      expect(await refused.text()).not.toContain('ava-mbp');
    }
  });

  it('answers generic errors for a malformed, unknown, denied or approved code, and 503 while the switch is off', async () => {
    for (const bad of ['', 'BCDF', 'BCDF-GHJK-LMNP', '<script>']) {
      const res = await details(bad);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_request' });
    }
    const unknown = await details('BCDF-GHJK');
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: 'invalid_user_code' });
    const code = await newCode({ kind: 'cli', hostLabel: 'ava-mbp' });
    const { csrf } = await page(code.userCode);
    expect((await deny(code.userCode, csrf)).status).toBe(200);
    expect((await details(code.userCode)).status).toBe(404);
    const other = await newCode({ kind: 'cli', hostLabel: 'ava-mbp' });
    vi.stubEnv('MATRIX_FLAGS', '');
    const off = await details(other.userCode);
    expect(off.status).toBe(503);
    expect(await off.text()).not.toContain('ava-mbp');
  });

  it('limits the details endpoint per verified source, whatever forwarding headers say', async () => {
    const code = await newCode({ kind: 'cli' });
    const statuses: number[] = [];
    for (let index = 0; index < 110; index += 1) {
      const res = await details(code.userCode, { authorization: 'Bearer clerk-alice', 'x-forwarded-for': `198.51.100.${index}`, 'cf-connecting-ip': `198.51.100.${index}` });
      statuses.push(res.status);
    }
    expect(statuses.filter((status) => status === 200).length).toBeLessThanOrEqual(100);
    expect(statuses.at(-1)).toBe(429);
  });

  it('the page fetches the details after sign-in and writes them as text', async () => {
    const code = await newCode({ kind: 'cli', hostLabel: 'ava-mbp' });
    const { html } = await page(code.userCode);
    const loader = html.slice(html.indexOf('async function loadDeviceDetails('), html.indexOf('async function continueDeviceOnboarding()'));
    expect(loader).toContain("'/auth/device/details?user_code=' + encodeURIComponent(userCode)");
    expect(loader).toContain('Authorization: `Bearer ${token}`');
    const render = html.slice(html.indexOf('function renderDeviceDetails('), html.indexOf('async function loadDeviceDetails('));
    expect(render).toContain('textContent');
    expect(render).not.toContain('innerHTML');
    // Only after a session token exists.
    const onboardingStart = html.indexOf('async function continueDeviceOnboarding()');
    const onboarding = html.slice(onboardingStart, html.indexOf('async function submitApproval(', onboardingStart));
    expect(onboarding.indexOf('if (!token)')).toBeLessThan(onboarding.indexOf('loadDeviceDetails(token)'));
    expect(onboarding.indexOf('loadDeviceDetails(token)')).toBeGreaterThan(-1);
    // Progress shows before the details read, and the computer check waits for it.
    expect(onboarding.indexOf('showLoadingState(')).toBeLessThan(onboarding.indexOf('loadDeviceDetails(token)'));
    expect(onboarding.indexOf('loadDeviceDetails(token)')).toBeLessThan(onboarding.indexOf('loadComputers(token)'));
    // The inline script still parses.
    const inline = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1]!).filter((body) => body.trim());
    expect(inline.length).toBeGreaterThan(0);
    for (const body of inline) expect(() => new Script(body)).not.toThrow();
  });

  it('ignores invalid metadata and still serves old clients', async () => {
    const hostile = await newCode({ kind: 'cli', label: '<script>alert(1)</script>' });
    expect((await page(hostile.userCode)).html).not.toContain('<script>alert(1)');
    expect(await (await details(hostile.userCode)).json()).toMatchObject({ clientKind: null, clientLabel: null });
    const old = await newCode();
    expect(await (await details(old.userCode)).json()).toMatchObject({ clientKind: null, clientLabel: null, hostLabel: null });
    expect((await page(old.userCode)).html).toContain('id="device-details"');
  });

  // Codex review P1: LC-2 asks for a Clerk bearer; a cookie-derived token is not one.
  it('refuses Deny from a session cookie without an Authorization bearer', async () => {
    const code = await newCode({ kind: 'cli' });
    const { csrf } = await page(code.userCode);
    const res = await deny(code.userCode, csrf, { token: null, cookie: `device_csrf=${csrf}; __session=clerk-alice` });
    expect(res.status).toBe(401);
    expect((await poll(code.deviceCode)).status).toBe(428);
  });

  // Codex review P1: the throttle keyed on headers any caller can set.
  it('throttles Deny per verified source, not per forwarding header', async () => {
    const code = await newCode({ kind: 'cli' });
    const { csrf } = await page(code.userCode);
    const statuses: number[] = [];
    for (let index = 0; index < 110; index += 1) {
      const res = await app.request('/auth/device/deny', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded', cookie: `device_csrf=${csrf}`,
          'cf-connecting-ip': `198.51.100.${index}`, 'x-forwarded-for': `198.51.100.${index}`, 'x-real-ip': `198.51.100.${index}`,
        },
        body: new URLSearchParams({ userCode: code.userCode, csrf }).toString(),
      });
      statuses.push(res.status);
    }
    expect(statuses[0]).toBe(401);
    expect(statuses.at(-1)).toBe(429);
  });

  it('lets a signed-in owner deny from a source whose anonymous details quota is exhausted', async () => {
    const code = await newCode({ kind: 'cli' });
    const { csrf } = await page(code.userCode);
    expect((await details(code.userCode, {})).status).toBe(401);
    let status = 401;
    for (let index = 0; index < 110 && status !== 429; index += 1) {
      status = (await details(code.userCode, {})).status;
    }
    expect(status).toBe(429);

    const denied = await deny(code.userCode, csrf);
    expect(denied.status).toBe(200);
    expect(await denied.json()).toEqual({ denied: true });
  });

  it('answers access_denied to every poll in the window, so a lost response cannot turn a denial into an expiry (Codex review P1)', async () => {
    const code = await newCode({ kind: 'cli' });
    const { csrf } = await page(code.userCode);
    expect((await poll(code.deviceCode)).status).toBe(428);
    const denied = await deny(code.userCode, csrf);
    expect(denied.status).toBe(200);
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await poll(code.deviceCode);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'access_denied' });
    }
    const approve = await app.request('/auth/device/approve', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: 'Bearer clerk-alice', cookie: `device_csrf=${csrf}` },
      body: new URLSearchParams({ userCode: code.userCode, csrf }).toString(),
    });
    // Refused: the denied code reads as expired to an approval.
    expect([404, 410]).toContain(approve.status);
  });

  it('refuses Deny without the CSRF double-submit or a session, and leaves the code pending', async () => {
    const code = await newCode({ kind: 'cli' });
    const { csrf } = await page(code.userCode);
    expect((await deny(code.userCode, csrf, { cookie: 'device_csrf=other' })).status).toBe(403);
    expect((await deny(code.userCode, csrf, { token: null })).status).toBe(401);
    expect((await deny(code.userCode, csrf, { token: 'forged' })).status).toBe(401);
    expect((await poll(code.deviceCode)).status).toBe(428);
  });

  it('answers 503 unavailable while the lifecycle flag is off', async () => {
    const code = await newCode({ kind: 'cli' });
    const { csrf, html } = await page(code.userCode);
    vi.stubEnv('MATRIX_FLAGS', '');
    expect((await deny(code.userCode, csrf)).status).toBe(503);
    expect(html).toContain('id="deny-button"');
    expect((await page(code.userCode)).html).not.toContain('id="deny-button"');
  });

  it('answers 503 when the PostHog switch is off, asking for the same identity as the page', async () => {
    const flags = { configured: true, evaluate: vi.fn(async () => false), onFlagChange: () => () => undefined, shutdown: async () => undefined };
    const gated = createApp({
      db, orchestrator: createOrchestrator({ db, docker: { listNetworks: vi.fn().mockResolvedValue([{ Name: 'matrixos-net' }]) } as never }),
      clerkAuth: createClerkAuth({ verifyToken: async () => ({ sub: 'user_alice' }) }), flags,
    });
    const code = await newCode({ kind: 'cli' });
    const { csrf } = await page(code.userCode);
    const res = await gated.request('/auth/device/deny', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: 'Bearer clerk-alice', cookie: `device_csrf=${csrf}` },
      body: new URLSearchParams({ userCode: code.userCode, csrf }).toString(),
    });
    expect(res.status).toBe(503);
    // The page and the endpoint ask PostHog for the same identity, so Deny never shows and then refuses.
    expect(flags.evaluate.mock.calls.map((call) => call[1])).toEqual(expect.arrayContaining([{ distinctId: 'platform:studio-v2-lifecycle' }]));
    expect(flags.evaluate.mock.calls.every((call) => call[1].distinctId === 'platform:studio-v2-lifecycle')).toBe(true);
    expect((await gated.request(`/auth/device?user_code=${code.userCode}`).then((r) => r.text()))).not.toContain('id="deny-button"');
  });

  it('keeps the denial on screen when pending onboarding returns an auth error', async () => {
    const code = await newCode({ kind: 'cli' });
    const { html } = await page(code.userCode);
    const inventory = Promise.withResolvers<Response>();
    const inventoryStarted = Promise.withResolvers<void>();
    const fetch = vi.fn(async (url: string) => {
      if (url.startsWith('/auth/device/details')) return Response.json({});
      if (url === '/auth/device/deny') return Response.json({ denied: true });
      expect(url).toBe('/api/auth/computers?include=owned');
      inventoryStarted.resolve();
      return inventory.promise;
    });
    const pageScript = startApprovalScript(html, fetch);
    const onboarding = pageScript.continueDeviceOnboarding();
    await inventoryStarted.promise;
    await pageScript.submitDenial();
    inventory.resolve(new Response(null, { status: 401 }));
    await onboarding;
    await pageScript.submitApproval({ preventDefault: vi.fn() });

    expect(pageScript.status.textContent).toBe('Sign-in denied. Nothing was connected.');
    expect(pageScript.form.style.display).toBe('none');
    expect(pageScript.signin.style.display).toBe('none');
    expect(pageScript.mountSignUp).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('limits Deny to 10 per minute per owner with a bounded window map', () => {
    let at = 0;
    const limiter = createDenyLimiter(() => at, 3);
    for (let index = 0; index < DENY_LIMIT_PER_MINUTE; index += 1) expect(limiter.allow('user_a')).toBe(true);
    expect(limiter.allow('user_a')).toBe(false);
    at += 60_000;
    expect(limiter.allow('user_a')).toBe(true);
    for (const owner of ['user_b', 'user_c', 'user_d', 'user_e']) limiter.allow(owner);
    expect(limiter.size()).toBeLessThanOrEqual(3);
  });
});

describe('coarse IP prefix and CLI metadata', () => {
  it('reduces IPv4 to /24 and IPv6 to /48, and refuses anything else', () => {
    expect(coarseIpPrefix('203.0.113.77')).toBe('203.0.113.0/24');
    expect(coarseIpPrefix('::ffff:198.51.100.9')).toBe('198.51.100.0/24');
    expect(coarseIpPrefix('2001:db8:abcd:12::1')).toBe('2001:db8:abcd::/48');
    expect(coarseIpPrefix('2001:db8::1')).toBe('2001:db8:0::/48');
    for (const bad of ['', 'not-an-ip', '999.1.1.1', '1.2.3', '::1::2', null]) expect(coarseIpPrefix(bad)).toBeNull();
  });

  it('sends a bounded, sanitized host label', () => {
    expect(cliClientMetadata('ava-mbp')).toEqual({ kind: 'cli', label: 'matrix login', hostLabel: 'ava-mbp' });
    expect(cliClientMetadata('<x>'.repeat(40)).hostLabel?.length).toBeLessThanOrEqual(64);
    expect(cliClientMetadata('<>')).toEqual({ kind: 'cli', label: 'matrix login' });
  });

  it('stops the CLI with "Sign-in denied." when the poll answers access_denied', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: 'access_denied' }, { status: 400 }));
    vi.useFakeTimers();
    const pending = pollForToken({ platformUrl: 'https://platform.test', clientId: 'matrixos-cli' }, 'dev_code', 1, 60, '/nonexistent/auth.json');
    const assertion = expect(pending).rejects.toMatchObject({ message: 'Sign-in denied.', code: 'login_denied' });
    await vi.advanceTimersByTimeAsync(1_000);
    await assertion;
    expect(formatCliErrorMessage('login_denied')).toBe('Sign-in denied.');
    vi.useRealTimers();
    fetchMock.mockRestore();
  });
});

describe('device request time', () => {
  // Greptile on #4098: the production driver returns BIGINT as a string, and
  // new Date('1700000000000') is invalid, which hid the details and Deny.
  it('reads created_at as a number or as the driver string', async () => {
    const { requestedAtIso } = await import('../../../packages/platform/src/device-flow.js');
    expect(requestedAtIso('1700000000000')).toBe('2023-11-14T22:13:20.000Z');
    expect(requestedAtIso(1700000000000)).toBe('2023-11-14T22:13:20.000Z');
  });
});

describe('denial during a platform rollback', () => {
  // Codex review P0: Deny set only denied_at, which the previous revision does
  // not read, so during a rollback an approval tab left open could still bind
  // a denied code. The denial now also expires the code in the same statement:
  // the previous revision refuses an expired code on approve and on poll.
  let db: PlatformDB;
  let at: number;
  const START = 1_800_000_000_000;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    at = START;
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  async function flow() {
    const { createDeviceFlow } = await import('../../../packages/platform/src/device-flow.js');
    return createDeviceFlow({
      db, verificationBase: 'https://app.test', now: () => at, intervalSec: 5,
      issueToken: async () => ({ token: 'issued', expiresAt: at + 1000, handle: 'alice' }),
    });
  }
  async function row(deviceCode: string) {
    return db.executor.selectFrom('device_codes').selectAll().where('device_code', '=', deviceCode).executeTakeFirst();
  }

  it('expires the code in the same write, so a revision that ignores denied_at refuses it too', async () => {
    const f = await flow();
    const code = await f.createDeviceCode();
    at += 10_000;
    expect(await f.denyDeviceCode(code.userCode)).toBe(true);
    const stored = await row(code.deviceCode);
    expect(Number(stored!.denied_at)).toBe(at);
    // What the previous revision checks on approve and poll: `expires_at < now`.
    expect(Number(stored!.expires_at)).toBeLessThan(at);
    expect(Number(stored!.expires_at)).toBeLessThan(START);
    expect(stored!.clerk_user_id).toBeNull();
    await expect(f.approveDeviceCode(code.userCode, 'user_alice')).rejects.toThrow('Expired user_code');
    expect((await row(code.deviceCode))?.clerk_user_id ?? null).toBeNull();
  });

  it('still tells the poller it was denied, after a refused approval, a repeat Deny and another code\'s cleanup', async () => {
    const f = await flow();
    const code = await f.createDeviceCode();
    at += 10_000;
    expect(await f.denyDeviceCode(code.userCode)).toBe(true);
    await expect(f.approveDeviceCode(code.userCode, 'user_alice')).rejects.toThrow('Expired user_code');
    // Repeat Deny changes nothing and reports nothing pending.
    expect(await f.denyDeviceCode(code.userCode)).toBe(false);
    expect(Number((await row(code.deviceCode))!.denied_at)).toBe(at);
    at += 1_000;
    await f.createDeviceCode(); // runs the expired-code cleanup
    expect(await f.getApprovalDetails(code.userCode)).toBeNull();
    // Every poll in the window gets the denial, so a lost response cannot become an expiry.
    expect(await f.pollDeviceCode(code.deviceCode)).toEqual({ status: 'denied' });
    expect(await f.pollDeviceCode(code.deviceCode)).toEqual({ status: 'denied' });
  });

  it('drops an unpolled denial once the code\'s original lifetime has passed', async () => {
    const f = await flow();
    const code = await f.createDeviceCode();
    at += 10_000;
    expect(await f.denyDeviceCode(code.userCode)).toBe(true);
    at += 899_000;
    await f.createDeviceCode();
    expect(await row(code.deviceCode)).toBeDefined();
    at += 2_000;
    await f.createDeviceCode();
    expect(await row(code.deviceCode)).toBeUndefined();
    expect(await f.pollDeviceCode(code.deviceCode)).toEqual({ status: 'expired' });
  });

  it('does not deny an approved or already expired code', async () => {
    const f = await flow();
    const approved = await f.createDeviceCode();
    await f.approveDeviceCode(approved.userCode, 'user_alice');
    expect(await f.denyDeviceCode(approved.userCode)).toBe(false);
    expect(Number((await row(approved.deviceCode))!.expires_at)).toBe(START + 900_000);
    const stale = await f.createDeviceCode();
    at += 901_000;
    expect(await f.denyDeviceCode(stale.userCode)).toBe(false);
  });
});

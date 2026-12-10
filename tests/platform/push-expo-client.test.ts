import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EXPO_PUSH_BASE_URL,
  ExpoPushClient,
  createExpoPushClientFromEnv,
  type ExpoPushMessage,
} from '../../packages/platform/src/push-devices/index.js';

// Spec 652 C3: the platform's Expo Push API client. Outcomes protected here:
// requests stay within Expo's batch limits and the 10 s timeout, the access
// token is sent only when configured, every failure is reported without
// Expo's own text, and the local fake Expo address cannot reach production.

type FetchCall = { url: string; init: RequestInit };

function recordingFetch(respond: (call: FetchCall) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return respond(call);
  });
  return { calls, fetch: fetchImpl as unknown as typeof fetch };
}

const message = (index: number): ExpoPushMessage => ({ to: `ExponentPushToken[${String(index).padStart(22, 'x')}]`, title: 'Matrix OS' });
const ticketsFor = (call: FetchCall) => Response.json({
  data: (JSON.parse(String(call.init.body)) as unknown[]).map((_, index) => ({ status: 'ok', id: `t-${index}` })),
});

describe('ExpoPushClient (spec 652 C3)', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('sends at most 100 messages per request, with a timeout and no access token by default', async () => {
    const recorder = recordingFetch(ticketsFor);
    const client = new ExpoPushClient({ fetch: recorder.fetch });

    const outcomes = await client.send(Array.from({ length: 250 }, (_, index) => message(index)));

    expect(recorder.calls.map(call => call.url)).toEqual(Array(3).fill(`${EXPO_PUSH_BASE_URL}/--/api/v2/push/send`));
    expect(recorder.calls.map(call => (JSON.parse(String(call.init.body)) as unknown[]).length)).toEqual([100, 100, 50]);
    for (const call of recorder.calls) {
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
      expect(call.init.redirect).toBe('error');
      expect(new Headers(call.init.headers).get('authorization')).toBeNull();
    }
    expect(outcomes).toHaveLength(250);
    expect(outcomes[249]).toEqual({ status: 'ok', ticketId: 't-49' });
  });

  it('sends the access token as a bearer when one is configured', async () => {
    const recorder = recordingFetch(ticketsFor);
    await new ExpoPushClient({ fetch: recorder.fetch, accessToken: 'expo-access-token' }).send([message(1)]);

    expect(new Headers(recorder.calls[0]!.init.headers).get('authorization')).toBe('Bearer expo-access-token');
  });

  it('asks for at most 1,000 receipts per request and keeps only answered ids', async () => {
    const recorder = recordingFetch((call) => {
      const { ids } = JSON.parse(String(call.init.body)) as { ids: string[] };
      return Response.json({ data: {
        [ids[0]!]: { status: 'ok' },
        [ids[1]!]: { status: 'error', message: 'secret upstream text', details: { error: 'DeviceNotRegistered' } },
        unrequested: { status: 'ok' },
      } });
    });
    const ids = Array.from({ length: 1_500 }, (_, index) => `ticket-${index}`);

    const receipts = await new ExpoPushClient({ fetch: recorder.fetch }).getReceipts(ids);

    expect(recorder.calls.map(call => (JSON.parse(String(call.init.body)) as { ids: string[] }).ids.length)).toEqual([1_000, 500]);
    expect(recorder.calls[0]!.url).toBe(`${EXPO_PUSH_BASE_URL}/--/api/v2/push/getReceipts`);
    expect([...receipts.entries()]).toEqual([
      ['ticket-0', { status: 'ok' }], ['ticket-1', { status: 'error', error: 'DeviceNotRegistered' }],
      ['ticket-1000', { status: 'ok' }], ['ticket-1001', { status: 'error', error: 'DeviceNotRegistered' }],
    ]);
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ['an Expo error status', () => Response.json({ errors: [{ message: 'secret upstream text' }] }, { status: 500 })],
    ['Expo rate limiting', () => new Response('secret upstream text', { status: 429 })],
    ['a network failure', () => { throw new TypeError('fetch failed: secret upstream text'); }],
  ])('reports a chunk lost to %s as unsent, without Expo\'s text', async (_name, respond) => {
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const recorder = recordingFetch(respond);

    const outcomes = await new ExpoPushClient({ fetch: recorder.fetch }).send([message(1), message(2)]);

    expect(outcomes).toEqual([{ status: 'unsent' }, { status: 'unsent' }]);
    const logged = [...stdout.mock.calls, ...error.mock.calls].map(call => String(call[0])).join('\n');
    expect(logged).toContain('push_relay.expo_unavailable');
    expect(logged).not.toContain('secret upstream text');
  });

  it('reports a request that outlives its timeout as unsent', async () => {
    const recorder = recordingFetch((call) => new Promise<Response>((_resolve, reject) => {
      call.init.signal?.addEventListener('abort', () => { reject(call.init.signal?.reason); });
    }));
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    expect(await new ExpoPushClient({ fetch: recorder.fetch, timeoutMs: 20 }).send([message(1)])).toEqual([{ status: 'unsent' }]);
  });

  it('reports an unreadable success as an unknown outcome, never as unsent', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const recorder = recordingFetch(() => Response.json({ data: [{ status: 'ok', id: 'only-one' }] }));

    expect(await new ExpoPushClient({ fetch: recorder.fetch }).send([message(1), message(2)]))
      .toEqual([{ status: 'unknown' }, { status: 'unknown' }]);
  });

  it('fails a receipts request Expo does not answer, so the next pass asks again', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const recorder = recordingFetch(() => new Response('busy', { status: 503 }));

    await expect(new ExpoPushClient({ fetch: recorder.fetch }).getReceipts(['ticket-1'])).rejects.toThrow('Expo push service unavailable');
  });

  it('takes the local fake Expo address only outside production and only on loopback', async () => {
    const urlOf = async (env: NodeJS.ProcessEnv) => {
      const recorder = recordingFetch(ticketsFor);
      await createExpoPushClientFromEnv(env, recorder.fetch).send([message(1)]);
      return recorder.calls[0]!.url;
    };
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    expect(await urlOf({ NODE_ENV: 'development', MATRIX_DEV_EXPO_PUSH_BASE_URL: 'http://127.0.0.1:9203' }))
      .toBe('http://127.0.0.1:9203/--/api/v2/push/send');
    for (const env of [
      { NODE_ENV: 'production', MATRIX_DEV_EXPO_PUSH_BASE_URL: 'http://127.0.0.1:9203' },
      { NODE_ENV: 'development', MATRIX_DEV_EXPO_PUSH_BASE_URL: 'https://attacker.example' },
      { NODE_ENV: 'development', MATRIX_DEV_EXPO_PUSH_BASE_URL: 'not a url' },
      { NODE_ENV: 'development' },
    ]) {
      expect(await urlOf(env)).toBe(`${EXPO_PUSH_BASE_URL}/--/api/v2/push/send`);
    }
  });
});

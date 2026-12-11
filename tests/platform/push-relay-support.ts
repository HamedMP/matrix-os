import { createHash, randomUUID } from 'node:crypto';
import { insertUserMachine, type NewUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { createApp } from '../../packages/platform/src/main.js';
import { buildPlatformVerificationToken } from '../../packages/platform/src/platform-token.js';
import {
  ExpoPushClient,
  pushDevicesView,
  registerExpoPushDevice,
  type ExpoPushMessage,
} from '../../packages/platform/src/push-devices/index.js';
import { stubOrchestrator } from './proxy-routing-test-utils.js';

// Spec 652 C3 test support, shared with the C4 gateway integration test: a
// fake Expo push service behind the real ExpoPushClient, plus the machine,
// bearer and phone fixtures a relay call needs.

export const RELAY_TEST_SECRET = 'push-relay-platform-secret-0123456789';
export const FAKE_EXPO_ORIGIN = 'http://expo.test';

export type FakeTicket =
  | { status: 'ok'; id: string }
  | { status: 'error'; message: string; details?: { error: string } };
export type FakeReceipt =
  | { status: 'ok' }
  | { status: 'error'; message: string; details?: { error: string } };

export interface FakeExpo {
  /** The production client, pointed at this fake through its fetch seam. */
  client: ExpoPushClient;
  /** Every message Expo accepted, in order. A failed request adds nothing. */
  messages: ExpoPushMessage[];
  /** Ticket ids handed out, in message order. */
  ticketIds: string[];
  /** Send requests received, including failed ones. */
  sendRequests: number;
  /** The ids of each getReceipts request. */
  receiptRequests: string[][];
  /** Request headers, in arrival order. */
  headers: Headers[];
  /** Chooses each accepted message's ticket. Defaults to ok with a fresh id. */
  ticket: (message: ExpoPushMessage) => FakeTicket;
  /** Receipts by ticket id; ids missing here are absent from the answer, as at Expo. */
  receipts: Map<string, FakeReceipt>;
  /** The next `count` send requests answer `status` and deliver nothing. */
  failSends(count: number, status?: number): void;
}

export function createFakeExpo(options: { accessToken?: string; timeoutMs?: number } = {}): FakeExpo {
  const failures: number[] = [];
  let issued = 0;
  const fake: FakeExpo = {
    client: undefined as unknown as ExpoPushClient,
    messages: [],
    ticketIds: [],
    sendRequests: 0,
    receiptRequests: [],
    headers: [],
    ticket: () => {
      issued += 1;
      return { status: 'ok', id: `ticket-${String(issued).padStart(4, '0')}` };
    },
    receipts: new Map(),
    failSends(count, status = 503) {
      for (let index = 0; index < count; index += 1) failures.push(status);
    },
  };
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== FAKE_EXPO_ORIGIN) throw new TypeError('The fake Expo only serves its own origin');
    fake.headers.push(new Headers(init?.headers));
    const payload = JSON.parse(String(init?.body)) as unknown;
    if (url.pathname === '/--/api/v2/push/send') {
      fake.sendRequests += 1;
      const failure = failures.shift();
      if (failure !== undefined) {
        return Response.json({ errors: [{ code: 'INTERNAL_SERVER_ERROR', message: 'upstream detail ExponentPushToken[leak]' }] },
          { status: failure });
      }
      const messages = payload as ExpoPushMessage[];
      const tickets = messages.map((message) => {
        const ticket = fake.ticket(message);
        if (ticket.status === 'ok') fake.ticketIds.push(ticket.id);
        return ticket;
      });
      fake.messages.push(...messages);
      return Response.json({ data: tickets });
    }
    if (url.pathname === '/--/api/v2/push/getReceipts') {
      const { ids } = payload as { ids: string[] };
      fake.receiptRequests.push(ids);
      return Response.json({ data: Object.fromEntries(ids.flatMap((id) => {
        const receipt = fake.receipts.get(id);
        return receipt ? [[id, receipt]] : [];
      })) });
    }
    return new Response('not found', { status: 404 });
  };
  fake.client = new ExpoPushClient({
    baseUrl: FAKE_EXPO_ORIGIN, fetch: fetchImpl as typeof fetch,
    ...(options.accessToken ? { accessToken: options.accessToken } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
  return fake;
}

/** Lowercase hex SHA-256 of a phone's push identity: the relay's `phones` entry. */
export function phoneHash(identity: string): string {
  return createHash('sha256').update(identity, 'utf8').digest('hex');
}

export function expoToken(seed: string | number): string {
  return `ExponentPushToken[${String(seed).padStart(22, 'x')}]`;
}

/** The bearer a hosted computer presents: HMAC(platformSecret, handle). */
export function relayBearer(handle: string, secret = RELAY_TEST_SECRET): string {
  return buildPlatformVerificationToken(handle, secret);
}

/** A running hosted computer owned by `clerkUserId`. */
export async function seedRelayMachine(db: PlatformDB, handle: string, clerkUserId: string,
  overrides: Partial<NewUserMachine> = {}): Promise<void> {
  await insertUserMachine(db, {
    machineId: randomUUID(), clerkUserId, handle, runtimeSlot: 'primary', status: 'running',
    provisionedAt: '2026-11-01T00:00:00.000Z', ...overrides,
  });
}

/** Registers a phone through the C1 repository; its identity is `identity-<seed>` unless given. */
export async function registerRelayPhone(db: PlatformDB, input: {
  clerkUserId: string; seed: string | number; identity?: string; at: Date;
}): Promise<{ id: string; token: string; hash: string }> {
  const identity = input.identity ?? `identity-${input.seed}`;
  const token = expoToken(input.seed);
  const { id } = await registerExpoPushDevice(pushDevicesView(db), {
    clerkUserId: input.clerkUserId, token, identity, platform: 'ios', label: `Phone ${input.seed}`,
  }, input.at);
  return { id, token, hash: phoneHash(identity) };
}

/** The real platform app with the fake Expo injected. */
export function createRelayTestApp(db: PlatformDB, expo: FakeExpo, env: NodeJS.ProcessEnv = {}) {
  return createApp({
    db, orchestrator: stubOrchestrator(), platformSecret: RELAY_TEST_SECRET, expoPush: expo.client,
    env: { ...process.env, ...env },
  });
}

type Requester = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

export function relayCall(app: Requester, handle: string, action: 'push' | 'dismiss', body: unknown,
  headers: Record<string, string> = { authorization: `Bearer ${relayBearer(handle)}` }) {
  return app.request(`/internal/containers/${handle}/notifications/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

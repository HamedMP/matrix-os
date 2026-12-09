import {
  MobileFleetSnapshotSchema,
  Ws6RabbitListSchema,
  Ws6RabbitSchema,
  Ws7AskResultSchema,
  Ws7CaptureSchema,
  Ws7DailySchema,
  Ws8PageSchema,
  localStamp,
  parseListings,
  rabbitRowFromWs6,
  sortRabbits,
  storeHomeView,
  type MobileFleetSnapshot,
  type RabbitRow,
  type StoreCard,
  type StoreHomeView,
  type StudioComputer,
  type Ws7AskResult,
  type Ws7Capture,
  type Ws7Daily,
} from "@matrix-os/contracts/mobile";

import { WebFeatureUnsupportedError } from "./web-mobile-data";

// swarm-stub: Web Mobile reads WS-6 rabbits, WS-7 brain and WS-8 store over their
// REST routes (same mapping as Native Mobile) until WS-2 @matrix-os/client lands.

const TIMEOUT_MS = 10_000;

function endpoint(baseUrl: string, path: string, query: Record<string, string> = {}): string {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${path}`;
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.toString();
}

async function call(url: string, init: { method: "GET" | "POST"; body?: unknown }, fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchImpl(url, {
    method: init.method,
    headers: init.body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 404) throw new WebFeatureUnsupportedError();
  if (!response.ok) throw new Error("Request failed");
  return response.json();
}

export async function readRabbits(computer: StudioComputer, fetchImpl: typeof fetch = fetch): Promise<RabbitRow[]> {
  const body = Ws6RabbitListSchema.parse(await call(endpoint(computer.baseUrl, "/api/rabbits"), { method: "GET" }, fetchImpl));
  return sortRabbits(body.rabbits.map((raw) => Ws6RabbitSchema.safeParse(raw)).flatMap((parsed) => (parsed.success ? [rabbitRowFromWs6(computer.id, parsed.data)] : [])));
}

export async function askBrain(computer: StudioComputer, question: string, fetchImpl: typeof fetch = fetch): Promise<Ws7AskResult> {
  return Ws7AskResultSchema.parse(await call(endpoint(computer.baseUrl, "/api/brain/ask"), { method: "POST", body: { question } }, fetchImpl));
}

export async function captureToBrain(computer: StudioComputer, text: string, fetchImpl: typeof fetch = fetch): Promise<Ws7Capture> {
  const body = { clientCaptureId: globalThis.crypto.randomUUID(), text, channel: "app", ...localStamp(new Date()) };
  return Ws7CaptureSchema.parse(await call(endpoint(computer.baseUrl, "/api/brain/captures"), { method: "POST", body }, fetchImpl));
}

/**
 * M17.2 fleet: computer health and usage left (WS-4 `agents.fleet.get`).
 * swarm-stub: WS-4 mission control, draft #4264, served as `POST /api/v1/agents.fleet.get`.
 */
export async function readFleet(computer: StudioComputer, fetchImpl: typeof fetch = fetch): Promise<MobileFleetSnapshot> {
  return MobileFleetSnapshotSchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/agents.fleet.get"), { method: "POST", body: {} }, fetchImpl));
}

/** Today's daily note and what was captured into it (WS-7 `/api/brain/daily/:date`). */
export async function readBrainDaily(computer: StudioComputer, date: string, fetchImpl: typeof fetch = fetch): Promise<Ws7Daily> {
  return Ws7DailySchema.parse(await call(endpoint(computer.baseUrl, `/api/brain/daily/${encodeURIComponent(date)}`), { method: "GET" }, fetchImpl));
}

export async function undoBrainCapture(computer: StudioComputer, captureId: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  await call(endpoint(computer.baseUrl, `/api/brain/captures/${encodeURIComponent(captureId)}/undo`), { method: "POST", body: {} }, fetchImpl);
}

export async function readStoreHome(computer: StudioComputer, fetchImpl: typeof fetch = fetch): Promise<StoreHomeView> {
  return storeHomeView(await call(endpoint(computer.baseUrl, "/api/store/catalog/home"), { method: "GET" }, fetchImpl));
}

export async function searchStore(computer: StudioComputer, query: string, fetchImpl: typeof fetch = fetch): Promise<StoreCard[]> {
  return parseListings(Ws8PageSchema.parse(await call(endpoint(computer.baseUrl, "/api/store/search", { q: query.slice(0, 120) }), { method: "GET" }, fetchImpl)).items);
}

/** The owner's primary computer, else the first online one (Brain and Store live there). */
export function homeComputer(computers: readonly StudioComputer[]): StudioComputer | null {
  const online = computers.filter((computer) => computer.availability === "available");
  return online.find((computer) => computer.slot === "primary") ?? online[0] ?? null;
}

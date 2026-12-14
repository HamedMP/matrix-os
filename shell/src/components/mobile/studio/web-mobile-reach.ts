import {
  MobileAcademyHomeSchema,
  MobileAgentPageSchema,
  MobileBrowserRunSchema,
  MobileBrowserRunsListSchema,
  MobileBrowserRunStepsSchema,
  mobileBrowserRunControlPath,
  MobileCapacitySchema,
  MobileJobComputerQuoteSchema,
  reclaimRequestFor,
  MobileFleetSnapshotSchema,
  MobileMentionSearchSchema,
  pageSendRequest,
  alwaysAllowRequest,
  MobileMissionActivitySchema,
  MobileMoveOptionsSchema,
  moveRequestFor,
  broadcastRequestFor,
  MobileRaceResponseSchema,
  pickRequestFor,
  type MobileRace,
  sessionNodes,
  Ws4NodesListSchema,
  type AgentNode,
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
  type MobileMoveOption,
  type MobileMoveOptions,
  type MobileAcademyHome,
  type MobileAgentPage,
  type MobileBrowserRun,
  type MobileBrowserRunStep,
  type MobileCapacity,
  type MobileReclaimProposal,
  type MobileMentionTarget,
  type MobileMissionActivity,
  type MobilePendingPermission,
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

export class WebMobileReachRequestError extends Error {
  constructor(readonly status: number) {
    super("Request failed");
    this.name = "WebMobileReachRequestError";
  }
}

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
  if (!response.ok) throw new WebMobileReachRequestError(response.status);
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

/** M17.9 memory pressure and job-computer suggestions (WS-4 `agents.capacity.get`; swarm-stub, draft #4264). */
export async function readCapacity(computer: StudioComputer, fetchImpl: typeof fetch = fetch): Promise<MobileCapacity> {
  return MobileCapacitySchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/agents.capacity.get"), { method: "POST", body: {} }, fetchImpl));
}

/** M17.9 reclaim all or chosen idle items (WS-4 `agents.capacity.reclaim`; swarm-stub). */
export async function reclaim(computer: StudioComputer, proposal: MobileReclaimProposal, itemIds: readonly string[] | null, fetchImpl: typeof fetch = fetch): Promise<void> {
  await call(endpoint(computer.baseUrl, "/api/v1/agents.capacity.reclaim"), { method: "POST", body: reclaimRequestFor(proposal, itemIds) }, fetchImpl);
}

/** M17.9 approve a job computer: quote, then create (WS-4 `agents.capacity.{quoteJobComputer,createJobComputer}`; swarm-stub). */
export async function approveJobComputer(computer: StudioComputer, goalId: string, jobLabel: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const quote = MobileJobComputerQuoteSchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/agents.capacity.quoteJobComputer"), { method: "POST", body: { goalId, jobLabel } }, fetchImpl));
  await call(endpoint(computer.baseUrl, "/api/v1/agents.capacity.createJobComputer"), { method: "POST", body: { quoteId: quote.quoteId, clientRequestId: globalThis.crypto.randomUUID() } }, fetchImpl);
}

/** M17.6 an agent's page (WS-4 `agents.pages.get`; swarm-stub, draft #4264). */
export async function readAgentPage(computer: StudioComputer, lineageId: string, fetchImpl: typeof fetch = fetch): Promise<MobileAgentPage> {
  return MobileAgentPageSchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/agents.pages.get"), { method: "POST", body: { lineageId } }, fetchImpl));
}

/** M17.6 send a message on an agent's page (WS-4 `agents.pages.send`; swarm-stub, draft #4264). */
export async function sendOnPage(computer: StudioComputer, lineageId: string, text: string, refs: readonly MobileMentionTarget[], fetchImpl: typeof fetch = fetch): Promise<void> {
  await call(endpoint(computer.baseUrl, "/api/v1/agents.pages.send"), { method: "POST", body: pageSendRequest(lineageId, text, refs, globalThis.crypto.randomUUID()) }, fetchImpl);
}

/** M17.7 mention targets (WS-4 `agents.refs.search`; swarm-stub, draft #4264). */
export async function searchMentions(computer: StudioComputer, query: string, lineageId: string, fetchImpl: typeof fetch = fetch): Promise<MobileMentionTarget[]> {
  const body = MobileMentionSearchSchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/agents.refs.search"), { method: "POST", body: { q: query.slice(0, 80), lineageId } }, fetchImpl));
  return body.targets.filter((target) => !target.archived);
}

/** M17.4 Always allow: a standing rule from a pending permission (WS-4 `agents.rules.create`; swarm-stub, draft #4264). */
export async function createRule(computer: StudioComputer, pending: MobilePendingPermission, scope: "agent" | "project", fetchImpl: typeof fetch = fetch): Promise<void> {
  await call(endpoint(computer.baseUrl, "/api/v1/agents.rules.create"), { method: "POST", body: alwaysAllowRequest(pending, scope) }, fetchImpl);
}

/** M17.3 where an agent can move (WS-4 `agents.moves.options`; swarm-stub, draft #4264). */
export async function readMoveOptions(computer: StudioComputer, nodeId: string, fetchImpl: typeof fetch = fetch): Promise<MobileMoveOptions> {
  return MobileMoveOptionsSchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/agents.moves.options"), { method: "POST", body: { nodeId } }, fetchImpl));
}

/** M17.3 Move (WS-4 `agents.moves.start`; swarm-stub, draft #4264). */
export async function startMove(computer: StudioComputer, nodeId: string, option: MobileMoveOption, fetchImpl: typeof fetch = fetch): Promise<void> {
  await call(endpoint(computer.baseUrl, "/api/v1/agents.moves.start"), { method: "POST", body: moveRequestFor(nodeId, option, globalThis.crypto.randomUUID()) }, fetchImpl);
}

/**
 * M17.1 Needs you and M17.4 pending permissions from mission control (WS-4 `agents.activity.get`).
 * swarm-stub: WS-4 mission control, draft #4264, served as `POST /api/v1/agents.activity.get`.
 */
export async function readMissionActivity(computer: StudioComputer, fetchImpl: typeof fetch = fetch): Promise<MobileMissionActivity> {
  return MobileMissionActivitySchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/agents.activity.get"), { method: "POST", body: {} }, fetchImpl));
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

// Shared with Native (mission control and Brain pick the same computer).
export { homeComputer } from "@matrix-os/contracts/mobile";

// swarm-stub: browser use (`browser.runs.*`, draft #4267), served as `POST /api/v1/<operation>`.

/** M16 the owner's browser runs on this computer. */
export async function listBrowserRuns(computer: StudioComputer, fetchImpl: typeof fetch = fetch): Promise<MobileBrowserRun[]> {
  return MobileBrowserRunsListSchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/browser.runs.list"), { method: "POST", body: { limit: 50 } }, fetchImpl)).runs;
}

export async function readBrowserRun(computer: StudioComputer, runId: string, fetchImpl: typeof fetch = fetch): Promise<MobileBrowserRun> {
  return MobileBrowserRunSchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/browser.runs.get"), { method: "POST", body: { runId } }, fetchImpl));
}

export async function readBrowserSteps(computer: StudioComputer, runId: string, fetchImpl: typeof fetch = fetch): Promise<MobileBrowserRunStep[]> {
  return MobileBrowserRunStepsSchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/browser.runs.steps"), { method: "POST", body: { runId } }, fetchImpl)).steps;
}

/** M16.2 decide a risky step. Web Mobile decides as the owner's session (`via: "studio"`). */
export async function decideBrowserStep(computer: StudioComputer, runId: string, approvalId: string, decision: "allow_once" | "allow_in_chat" | "not_now" | "cancel", fetchImpl: typeof fetch = fetch): Promise<MobileBrowserRun> {
  return MobileBrowserRunSchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/browser.runs.decide"), { method: "POST", body: { runId, approvalId, decision, via: "studio" } }, fetchImpl));
}

/** M16.3 take control, hand back, or stop: revision-checked writes. */
export async function controlBrowserRun(computer: StudioComputer, run: Pick<MobileBrowserRun, "runId" | "revision">, action: "takeControl" | "handBack" | "stop", fetchImpl: typeof fetch = fetch): Promise<MobileBrowserRun> {
  return MobileBrowserRunSchema.parse(await call(endpoint(computer.baseUrl, mobileBrowserRunControlPath(action)), { method: "POST", body: { runId: run.runId, baseRevision: run.revision } }, fetchImpl));
}

// swarm-stub: Academy (`academy.*`, cloud-86 draft #4266), served as `POST /api/v1/<operation>`.

// swarm-stub: WS-4 `agents.races.{get,pick}` (draft #4264), as Native Mobile calls them (M4.7).

/** A race, for Pick a winner. */
export async function readRace(computer: StudioComputer, raceId: string, fetchImpl: typeof fetch = fetch): Promise<MobileRace> {
  return MobileRaceResponseSchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/agents.races.get"), { method: "POST", body: { raceId } }, fetchImpl)).race;
}

/** Keeps one run's branch, against the race as shown. */
export async function pickRaceWinner(computer: StudioComputer, race: MobileRace, entryId: string, fetchImpl: typeof fetch = fetch): Promise<MobileRace> {
  return MobileRaceResponseSchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/agents.races.pick"), { method: "POST", body: pickRequestFor(race, entryId) }, fetchImpl)).race;
}

/** M18.1 the Academy home. */
export async function readAcademyHome(computer: StudioComputer, fetchImpl: typeof fetch = fetch): Promise<MobileAcademyHome> {
  return MobileAcademyHomeSchema.parse(await call(endpoint(computer.baseUrl, "/api/v1/academy.home"), { method: "POST", body: {} }, fetchImpl));
}

/** M18.1 start a lesson on this computer, in a throwaway worktree of the project (or the sample repo). */
export async function startAcademyLesson(computer: StudioComputer, lessonId: string, project: string | null, fetchImpl: typeof fetch = fetch): Promise<void> {
  await call(endpoint(computer.baseUrl, "/api/v1/academy.lessons.start"), { method: "POST", body: { lessonId, computerId: computer.id, project } }, fetchImpl);
}

/** M18.1 dismiss a pick from AI Insights. */
export async function dismissAcademyPick(computer: StudioComputer, id: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  await call(endpoint(computer.baseUrl, "/api/v1/academy.picks.dismiss"), { method: "POST", body: { id } }, fetchImpl);
}

// swarm-stub: WS-4 `GET /api/agents/nodes`, `POST /api/agents/nodes/:id/send` and
// `agents.broadcast` (draft #4264), as Native Mobile calls them (M3.7/M3.9/M3.10).

/** This session's agent node and its children; a plain shell has no node. */
export async function readSessionAgents(computer: StudioComputer, sessionId: string, fetchImpl: typeof fetch = fetch): Promise<{ nodeId: string | null; children: AgentNode[] }> {
  const list = Ws4NodesListSchema.parse(await call(endpoint(computer.baseUrl, "/api/agents/nodes"), { method: "GET" }, fetchImpl));
  return sessionNodes(list.nodes, sessionId, (id) => (id === null || id === computer.id ? computer.label : id));
}

/** Steer now: the agent reads the note at its next step. */
export async function steerNode(computer: StudioComputer, nodeId: string, text: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  await call(endpoint(computer.baseUrl, `/api/agents/nodes/${encodeURIComponent(nodeId)}/send`), { method: "POST", body: { text } }, fetchImpl);
}

/** Send to all: one note to every child still running, at most 20. */
export async function broadcastToChildren(computer: StudioComputer, children: readonly AgentNode[], text: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  await call(endpoint(computer.baseUrl, "/api/v1/agents.broadcast"), { method: "POST", body: broadcastRequestFor(children, text, globalThis.crypto.randomUUID()) }, fetchImpl);
}

// @vitest-environment jsdom
// Spec 2797 → C3 compose client. The platform proxy ends HTTP requests after
// 30 s and a real turn takes ~40 s, so the client starts a turn with one short
// request and follows it over `compose.*` frames, polling `GET /compose/:id`
// when the socket is not there. Faults caught: a turn followed by one long
// request; draft ops kept after a failed or stopped turn; frames that arrive
// before the start reply lost; a dropped socket leaving the composer spinning
// forever; polling that never gives up; a question or trust prompt not reaching
// the host, or cleared before the server confirms; server words that are not
// on the allowlist shown to the owner.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlackboardSocket } from "../../../shell/src/blackboard/compose/socket";
import { ComposeClient } from "../../../shell/src/blackboard/compose/client";
import { FakeSocket, respond, TURN_ID, VIEW_ID } from "./realtime-fakes";
import { INVALID_MESSAGES } from "../../../packages/gateway/src/blackboard/compose-reasons.js";

const GENERIC = "Something went wrong. Try again.";
const OP = { op: "add", path: "/root/children/-", value: { id: "n_new", type: "text", props: { text: "Drafted" } } };

interface Setup {
  client: ComposeClient;
  socket: BlackboardSocket;
  fetchMock: ReturnType<typeof vi.fn>;
  onCommitted: ReturnType<typeof vi.fn>;
  routes: Map<string, () => Response | Promise<Response>>;
}

async function setup({ connect = true } = {}): Promise<Setup> {
  const routes = new Map<string, () => Response | Promise<Response>>();
  routes.set("POST /api/blackboard/compose", () => respond({ turnId: TURN_ID }, 202));
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${new URL(url).pathname}`;
    const route = routes.get(key);
    return route ? route() : respond({ error: "Not found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  const socket = new BlackboardSocket({ url: async () => "ws://gateway/ws/blackboard?token=t", create: (url) => new FakeSocket(url) });
  socket.start();
  await vi.waitFor(() => expect(FakeSocket.instances.length).toBe(1));
  if (connect) FakeSocket.latest().accept();
  const onCommitted = vi.fn(async () => undefined);
  const client = new ComposeClient({ gatewayUrl: "http://gateway", socket, onCommitted });
  return { client, socket, fetchMock, onCommitted, routes };
}

const state = (client: ComposeClient) => client.store.getState();

beforeEach(() => {
  FakeSocket.reset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("following a turn over the socket", () => {
  it("starts with one short request, draws draft ops as they stream and commits on done", async () => {
    const { client, fetchMock, onCommitted } = await setup();
    await client.send({ text: "plan my week", context: { viewId: VIEW_ID } });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://gateway/api/blackboard/compose");
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ text: "plan my week", model: "auto", context: { viewId: VIEW_ID } });
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
    expect(state(client).phase.kind).toBe("thinking");

    const socket = FakeSocket.latest();
    socket.emit({ type: "compose.status", turnId: TURN_ID, step: "layout", text: "ignored model words" });
    expect(state(client).phase).toMatchObject({ kind: "thinking", step: 2 });
    socket.emit({ type: "compose.op", turnId: TURN_ID, viewId: VIEW_ID, ops: [OP] });
    expect(state(client).draft).toEqual({ turnId: TURN_ID, viewId: VIEW_ID, ops: [OP] });

    socket.emit({ type: "compose.done", turnId: TURN_ID, viewId: VIEW_ID, revision: 4, summary: "Added your week" });
    expect(onCommitted).toHaveBeenCalledWith(VIEW_ID, 4);
    await vi.waitFor(() => expect(state(client).draft).toBeNull());
    expect(state(client).phase).toEqual({ kind: "done", note: "Added your week" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps frames that arrive before the start reply", async () => {
    const { client, routes } = await setup();
    let release!: () => void;
    routes.set("POST /api/blackboard/compose", () => new Promise<Response>((resolve) => {
      release = () => resolve(respond({ turnId: TURN_ID }, 202));
    }));
    const sending = client.send({ text: "plan my week", context: {} });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    FakeSocket.latest().emit({ type: "compose.op", turnId: TURN_ID, viewId: VIEW_ID, ops: [OP] });
    release();
    await sending;
    expect(state(client).draft?.ops).toEqual([OP]);
  });

  it("ignores frames of other turns", async () => {
    const { client } = await setup();
    await client.send({ text: "plan my week", context: {} });
    FakeSocket.latest().emit({ type: "compose.failed", turnId: "turn_01JF9M4TZZZZZZZZZZZZZZZZ", code: "timeout", message: "Matrix took too long. Your view is unchanged." });
    expect(state(client).phase.kind).toBe("thinking");
  });

  it("drops the draft when the turn fails and shows an allowlisted message", async () => {
    const { client } = await setup();
    await client.send({ text: "plan my week", context: {} });
    const socket = FakeSocket.latest();
    socket.emit({ type: "compose.op", turnId: TURN_ID, viewId: VIEW_ID, ops: [OP] });
    socket.emit({ type: "compose.failed", turnId: TURN_ID, code: "view_changed", message: "This view changed while Matrix was working." });
    expect(state(client).draft).toBeNull();
    expect(state(client).phase).toEqual({ kind: "error", message: "This view changed while Matrix was working." });
  });

  it("shows every reason the gateway gives for a view it could not build", async () => {
    expect(INVALID_MESSAGES.length).toBeGreaterThan(5);
    for (const message of INVALID_MESSAGES) {
      const { client } = await setup();
      await client.send({ text: "show my AI usage on the left", context: {} });
      FakeSocket.latest().emit({ type: "compose.failed", turnId: TURN_ID, code: "invalid", message });
      expect(state(client).phase).toEqual({ kind: "error", message });
      client.dispose();
      FakeSocket.reset();
    }
  });

  it("replaces a failure message that is not on the allowlist with the generic one", async () => {
    const { client } = await setup();
    await client.send({ text: "plan my week", context: {} });
    FakeSocket.latest().emit({ type: "compose.failed", turnId: TURN_ID, code: "unavailable", message: "pg: connection to 10.0.0.5 refused" });
    expect(state(client).phase).toEqual({ kind: "error", message: GENERIC });
  });

  it("shows the allowlisted refusal when the turn cannot start, and the generic one otherwise", async () => {
    const { client, routes } = await setup();
    routes.set("POST /api/blackboard/compose", () => respond({ error: "No AI model is ready. Connect one in Settings, under Agents & providers.", code: "no_route" }, 422));
    await client.send({ text: "plan my week", context: {} });
    expect(state(client).phase).toEqual({ kind: "error", message: "No AI model is ready. Connect one in Settings, under Agents & providers." });

    routes.set("POST /api/blackboard/compose", () => respond({ error: "Error: ECONNREFUSED /home/matrix/home" }, 500));
    await client.send({ text: "plan my week", context: {} });
    expect(state(client).phase).toEqual({ kind: "error", message: GENERIC });
  });
});

describe("polling when the socket is not there", () => {
  it("polls every 1.5 s after the socket drops and finishes the turn from the poll", async () => {
    const { client, routes, fetchMock, onCommitted } = await setup();
    vi.useFakeTimers();
    await client.send({ text: "plan my week", context: {} });
    routes.set(`GET /api/blackboard/compose/${TURN_ID}`, () => respond({ turnId: TURN_ID, status: "running", viewId: VIEW_ID }));
    FakeSocket.latest().drop();

    await vi.advanceTimersByTimeAsync(1_500);
    const polls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(`/compose/${TURN_ID}`)).length;
    expect(polls()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(polls()).toBe(2);

    routes.set(`GET /api/blackboard/compose/${TURN_ID}`, () => respond({ turnId: TURN_ID, status: "done", viewId: VIEW_ID, revision: 7, summary: "Made it" }));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(onCommitted).toHaveBeenCalledWith(VIEW_ID, 7);
    expect(state(client).phase).toEqual({ kind: "done", note: "Made it" });
    const settled = polls();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(polls()).toBe(settled);
  });

  it("polls from the start when the socket never opened", async () => {
    const { client, routes, onCommitted } = await setup({ connect: false });
    vi.useFakeTimers();
    routes.set(`GET /api/blackboard/compose/${TURN_ID}`, () => respond({ turnId: TURN_ID, status: "done", viewId: VIEW_ID, revision: 2, summary: "Done" }));
    await client.send({ text: "plan my week", context: {} });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(onCommitted).toHaveBeenCalledWith(VIEW_ID, 2);
  });

  it("gives up after 3 minutes with a fixed message and no draft", async () => {
    const { client, routes, fetchMock } = await setup({ connect: false });
    vi.useFakeTimers();
    routes.set(`GET /api/blackboard/compose/${TURN_ID}`, () => respond({ turnId: TURN_ID, status: "running", viewId: VIEW_ID }));
    await client.send({ text: "plan my week", context: {} });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(state(client).phase).toEqual({ kind: "error", message: "Matrix took too long. Your view is unchanged." });
    expect(state(client).draft).toBeNull();
    const calls = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it("shows the server's failure from the poll through the allowlist", async () => {
    const { client, routes } = await setup({ connect: false });
    vi.useFakeTimers();
    routes.set(`GET /api/blackboard/compose/${TURN_ID}`, () => respond({ turnId: TURN_ID, status: "failed", viewId: VIEW_ID, error: { code: "model", message: "Matrix could not reach your AI model. Check AI providers in Settings." } }));
    await client.send({ text: "plan my week", context: {} });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(state(client).phase).toEqual({ kind: "error", message: "Matrix could not reach your AI model. Check AI providers in Settings." });
  });
});

describe("stop, questions and trust prompts", () => {
  it("stops the turn through the gateway and drops the draft once it answers", async () => {
    const { client, routes, fetchMock } = await setup();
    routes.set(`POST /api/blackboard/compose/${TURN_ID}/stop`, () => respond({ ok: true }));
    await client.send({ text: "plan my week", context: {} });
    FakeSocket.latest().emit({ type: "compose.op", turnId: TURN_ID, viewId: VIEW_ID, ops: [OP] });
    await client.stop();
    const stopCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/stop"));
    expect((stopCall?.[1] as RequestInit).method).toBe("POST");
    expect(state(client).draft).toBeNull();
    expect(state(client).phase).toEqual({ kind: "error", message: "Stopped. Your view is unchanged." });
  });

  it("keeps the draft and the turn when the stop request fails", async () => {
    const { client, routes } = await setup();
    routes.set(`POST /api/blackboard/compose/${TURN_ID}/stop`, () => respond({ error: "Blackboard request failed" }, 503));
    await client.send({ text: "plan my week", context: {} });
    FakeSocket.latest().emit({ type: "compose.op", turnId: TURN_ID, viewId: VIEW_ID, ops: [OP] });
    await client.stop();
    expect(state(client).draft?.ops).toEqual([OP]);
    expect(state(client).phase.kind).toBe("thinking");
  });

  it("hands a question to the host and clears it only after the gateway takes the answer", async () => {
    const { client, routes, fetchMock } = await setup();
    await client.send({ text: "plan my week", context: {} });
    FakeSocket.latest().emit({ type: "compose.ask", turnId: TURN_ID, questionId: "q_0123456789abcdef", text: "Which week?", options: ["This week", "Next week"] });
    expect(state(client).ask).toEqual({ questionId: "q_0123456789abcdef", text: "Which week?", options: ["This week", "Next week"] });

    routes.set(`POST /api/blackboard/compose/${TURN_ID}/answer`, () => respond({ error: "Blackboard request failed" }, 503));
    await client.answer("q_0123456789abcdef", "Next week");
    expect(state(client).ask?.questionId).toBe("q_0123456789abcdef");

    routes.set(`POST /api/blackboard/compose/${TURN_ID}/answer`, () => respond({ ok: true }));
    await client.answer("q_0123456789abcdef", "Next week");
    const answerCall = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/answer")).at(-1);
    expect(JSON.parse(String((answerCall?.[1] as RequestInit).body))).toEqual({ questionId: "q_0123456789abcdef", answer: "Next week" });
    expect(state(client).ask).toBeNull();
  });

  it("keeps a question open while the turn waits for an answer, then resumes polling after it", async () => {
    const { client, routes } = await setup({ connect: false });
    vi.useFakeTimers();
    routes.set(`GET /api/blackboard/compose/${TURN_ID}`, () => respond({
      turnId: TURN_ID, status: "waiting", viewId: VIEW_ID, question: { questionId: "q_0123456789abcdef", text: "Which week?", options: ["This week"] },
    }));
    await client.send({ text: "plan my week", context: {} });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(state(client).ask?.text).toBe("Which week?");
    expect(state(client).phase).toMatchObject({ kind: "thinking", note: "Waiting for your answer" });

    routes.set(`POST /api/blackboard/compose/${TURN_ID}/answer`, () => respond({ ok: true }));
    routes.set(`GET /api/blackboard/compose/${TURN_ID}`, () => respond({ turnId: TURN_ID, status: "done", viewId: VIEW_ID, revision: 3, summary: "Planned next week" }));
    await client.answer("q_0123456789abcdef", "This week");
    await vi.advanceTimersByTimeAsync(1_500);
    expect(state(client).phase).toEqual({ kind: "done", note: "Planned next week" });
  });

  it("opens a trust prompt from the socket and closes it only when the server resolves it", async () => {
    const { client } = await setup();
    const socket = FakeSocket.latest();
    const request = { kind: "command", id: "tr_1", actor: "Matrix", command: "rm -rf build" };
    socket.emit({ type: "trust.request", request });
    expect(state(client).trust).toEqual(request);

    client.answerTrust("tr_1", { kind: "command", decision: "deny" });
    expect(socket.sent).toContainEqual({ type: "trust.answer", id: "tr_1", answer: { kind: "command", decision: "deny" } });
    expect(state(client).trust).toEqual(request);

    socket.emit({ type: "trust.resolved", id: "tr_1" });
    expect(state(client).trust).toBeNull();
  });

  it("refuses a trust request that does not match the host's shape", async () => {
    const { client } = await setup();
    FakeSocket.latest().emit({ type: "trust.request", request: { kind: "command", id: "tr_1", actor: "x".repeat(500), command: "ls" } });
    expect(state(client).trust).toBeNull();
  });
});

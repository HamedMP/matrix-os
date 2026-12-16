// Spec 2797 → "Models and cost reuse what Matrix already has" (T058). Faults
// caught: a compose turn on a route the Provider V3 snapshot does not mark
// runnable; a Matrix AI turn that bypasses the funded admission queue, its
// credential lease or the turn's claim key (so the relay could not hold and
// settle it); and an own-subscription turn that touches Matrix funding.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";

const kernel = vi.hoisted(() => ({ runComposeKernelTurn: vi.fn(async () => ({ text: "", tokensIn: 1, tokensOut: 1 })) }));
vi.mock("@matrix-os/kernel", async (importOriginal) => ({ ...(await importOriginal<object>()), runComposeKernelTurn: kernel.runComposeKernelTurn }));
const credentials = vi.hoisted(() => ({ buildKernelCredentialLaunch: vi.fn(async () => ({ env: { ANTHROPIC_API_KEY: "owner-key", PATH: "/usr/bin" } })) }));
vi.mock("../../../packages/gateway/src/kernel-credentials.js", async (importOriginal) => ({ ...(await importOriginal<object>()), ...credentials }));

import { blackboardToolDefinitions } from "../../../packages/kernel/src/tools/blackboard.js";
import { composeWeight, listComposeRoutes, resolveComposeRoute, ComposeRefusal } from "../../../packages/gateway/src/blackboard/compose-routing.js";
import { ComposeModelError, runFundedComposeTurn } from "../../../packages/gateway/src/blackboard/compose-funded.js";
import { createComposeRunner } from "../../../packages/gateway/src/blackboard/compose-runner.js";
import { createHarness, FLASH, fundingSummary, OWNER, PRINCIPAL, SONNET, snapshot, until, type Harness } from "./compose-harness.js";

const NOW = Date.parse("2026-12-16T12:00:00.000Z");
const TURN = "turn_01JF9M4TABCDEF";

function withExtras(): AiProviderSnapshotV3 {
  const value = snapshot(["owner_key", "matrix"]) as unknown as { accessSources: any[]; models: any[] };
  value.accessSources.push(
    { id: "owner_openai_key", state: "ready", staleAfter: null, eligibleModelIds: ["gpt-6"] },
    { id: "matrix_included", state: "ready", staleAfter: "2026-12-16T11:00:00.000Z", eligibleModelIds: ["claude-haiku-5"] },
  );
  value.accessSources[0].eligibleModelIds.push("claude-retired", "claude-no-tools");
  value.models.push(
    { id: "claude-retired", vendor: "anthropic", status: "retired", capabilities: ["tools"], eligibleAccessSourceIds: ["owner_anthropic_key"] },
    { id: "claude-no-tools", vendor: "anthropic", status: "current", capabilities: [], eligibleAccessSourceIds: ["owner_anthropic_key"] },
    { id: "gpt-6", vendor: "openai", status: "current", capabilities: ["tools"], eligibleAccessSourceIds: ["owner_openai_key"] },
    { id: "claude-haiku-5", vendor: "anthropic", status: "current", capabilities: ["tools"], eligibleAccessSourceIds: ["matrix_included"] },
  );
  return value as unknown as AiProviderSnapshotV3;
}

function deps() {
  const port = () => vi.fn(async () => ({ ok: true }));
  return {
    turnId: TURN, ownerId: OWNER, turns: { isLive: () => true },
    views: { catalog: vi.fn(async () => ({ blocks: ["stat"] })), get: port(), sources: port() },
    drafts: { patch: port(), commit: vi.fn(async () => ({ ok: true, revision: 2 })), patchSpace: port() },
    ask: { ask: vi.fn(async () => ({ answered: false as const })) }, blocks: { create: port() },
  };
}

function funded() {
  const provider = {
    enabled: true as const, maxRunMs: 60_000, invalidate: vi.fn(), close: vi.fn(),
    getCredential: vi.fn(async () => ({ token: "funded-token", tokenId: "t1", expiresAt: "2026-12-16T13:00:00.000Z", relayBaseUrl: "https://relay.example/v1", maxRunMs: 60_000, requestClass: "interactive" as const })),
  };
  const admission = {
    close: vi.fn(),
    run: vi.fn(async (_input: unknown, attempt: () => Promise<{ kind: "done"; value: unknown } | { kind: "busy" }>) => {
      for (;;) {
        const result = await attempt();
        if (result.kind === "done") return result.value;
      }
    }),
  };
  return { provider, admission };
}

function json(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
}

describe("compose routing", () => {
  it("offers only routes the snapshot marks runnable", () => {
    expect(listComposeRoutes(withExtras(), NOW)).toEqual([
      { accessSourceId: "owner_anthropic_key", modelId: SONNET, funded: false },
      { accessSourceId: "matrix_cloudflare", modelId: FLASH, funded: true },
    ]);
    for (const [accessSourceId, modelId] of [["owner_anthropic_key", "claude-retired"], ["owner_anthropic_key", "claude-no-tools"], ["owner_openai_key", "gpt-6"], ["matrix_included", "claude-haiku-5"], ["owner_anthropic_key", "not-in-snapshot"]] as const) {
      expect(() => resolveComposeRoute(withExtras(), { accessSourceId, modelId }, NOW)).toThrow(ComposeRefusal);
    }
  });

  it("follows the owner's active choice on Auto, then Matrix AI's managed default", () => {
    const both = snapshot(["owner_key", "matrix"], { accessSourceId: "owner_anthropic_key", modelId: SONNET });
    expect(resolveComposeRoute(both, "auto", NOW)).toMatchObject({ runner: "kernel", modelId: SONNET });
    expect(resolveComposeRoute(snapshot(["owner_key", "matrix"]), "auto", NOW)).toMatchObject({ runner: "funded", modelId: FLASH, api: "openai-completions" });
    expect(() => resolveComposeRoute(snapshot([]), "auto", NOW)).toThrow(expect.objectContaining({ code: "no_route" }));
  });
});

const HAIKU = "claude-haiku-5";
const OPUS = "claude-opus-5";

/** The owner's Anthropic key offers a light, a standard and a strong model; Sonnet is the owner's default. */
function tiered(options: { opus?: "current" | "retired"; active?: "owner" | "matrix" } = {}): AiProviderSnapshotV3 {
  const active = options.active === "matrix" ? { accessSourceId: "matrix_cloudflare", modelId: FLASH } : { accessSourceId: "owner_anthropic_key", modelId: SONNET };
  const value = snapshot(["owner_key", "matrix"], active) as unknown as { accessSources: any[]; models: any[] };
  value.accessSources[0].eligibleModelIds.push(HAIKU, OPUS);
  value.models.push(
    { id: HAIKU, vendor: "anthropic", status: "current", capabilities: ["tools"], eligibleAccessSourceIds: ["owner_anthropic_key"] },
    { id: OPUS, vendor: "anthropic", status: options.opus ?? "current", capabilities: ["tools"], eligibleAccessSourceIds: ["owner_anthropic_key"] },
  );
  return value as unknown as AiProviderSnapshotV3;
}

describe("light and strong models on Auto", () => {
  let harness: Harness | undefined;
  afterEach(async () => {
    await harness?.close();
    harness = undefined;
  });

  it("weighs a turn from its request: one selected node is light, a new app or a new block is strong", () => {
    const view = "view_01JF9M4T";
    expect(composeWeight({ text: "Call it spent", viewId: view, nodeIds: ["n_total"] })).toBe("light");
    expect(composeWeight({ text: "Tidy these", viewId: view, nodeIds: ["n_total", "n_cats"] })).toBe("standard");
    expect(composeWeight({ text: "Group agents by project", viewId: view })).toBe("standard");
    expect(composeWeight({ text: "Make a habit tracker app with a table for each day" })).toBe("strong");
    expect(composeWeight({ text: "Make a block that shows my meetings as arcs", viewId: view })).toBe("strong");
    expect(composeWeight({ text: "Show my notes" })).toBe("standard");
  });

  it("picks a lighter or stronger model on the owner's default route, and the default otherwise", () => {
    expect(resolveComposeRoute(tiered(), "auto", NOW, "light")).toMatchObject({ runner: "kernel", modelId: HAIKU });
    expect(resolveComposeRoute(tiered(), "auto", NOW, "standard")).toMatchObject({ runner: "kernel", modelId: SONNET });
    expect(resolveComposeRoute(tiered(), "auto", NOW, "strong")).toMatchObject({ runner: "kernel", modelId: OPUS });
    expect(resolveComposeRoute(tiered(), "auto", NOW)).toMatchObject({ modelId: SONNET });
  });

  it("keeps an explicit model, and never leaves runnable routes or the default access source", () => {
    expect(resolveComposeRoute(tiered(), { accessSourceId: "owner_anthropic_key", modelId: SONNET }, NOW, "strong")).toMatchObject({ modelId: SONNET });
    expect(resolveComposeRoute(tiered({ opus: "retired" }), "auto", NOW, "strong")).toMatchObject({ modelId: SONNET });
    expect(resolveComposeRoute(snapshot(["owner_key"], { accessSourceId: "owner_anthropic_key", modelId: SONNET }), "auto", NOW, "light")).toMatchObject({ modelId: SONNET });
    // Matrix AI is the default: no stronger model there, and the owner's key is a different route.
    expect(resolveComposeRoute(tiered({ active: "matrix" }), "auto", NOW, "strong")).toMatchObject({ runner: "funded", modelId: FLASH });
    expect(resolveComposeRoute(tiered({ active: "matrix" }), "auto", NOW, "light")).toMatchObject({ runner: "funded", modelId: FLASH });
  });

  it("runs a compose turn on the model its weight picks", async () => {
    harness = await createHarness({ snapshot: tiered() });
    const { id } = await harness.createMoney();
    const light = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Call it spent", model: "auto", context: { viewId: id, nodeIds: ["n_total"] } });
    await until(() => harness!.compose.get(OWNER, light.turnId)?.status === "done");
    const strong = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Make a habit tracker app with a table", model: "auto", context: {} });
    await until(() => harness!.compose.get(OWNER, strong.turnId)?.status === "done");
    expect(harness.runs.map((run) => run.route.modelId)).toEqual([HAIKU, OPUS]);
  });
});

describe("Matrix AI compose turns", () => {
  it("send every model request through the funded queue with a lease and the turn's claim key", async () => {
    const { provider, admission } = funded();
    const requests: Array<{ url: string; headers: Headers; body: any }> = [];
    const replies = [
      json({}, { status: 429, headers: { "x-matrix-funded-reason": "busy" } }),
      json({ choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "views_catalog", arguments: "{}" } }] } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }),
      json({ choices: [{ finish_reason: "stop", message: { content: "Here is your view." } }], usage: { prompt_tokens: 120, completion_tokens: 8 } }),
    ];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      requests.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
      return replies.shift()!;
    });
    const value = deps();
    const result = await runFundedComposeTurn({
      route: { runner: "funded", api: "openai-completions", modelId: FLASH, maxOutputTokens: 8_192 },
      turnId: TURN, system: "system", prompt: "Make a view", tools: blackboardToolDefinitions(value), signal: new AbortController().signal,
      provider: provider as never, admission: admission as never, fetchImpl: fetchImpl as never,
    });

    expect(result).toEqual({ text: "Here is your view.", tokensIn: 220, tokensOut: 18 });
    expect(admission.run).toHaveBeenCalledTimes(2);
    expect(admission.run.mock.calls.every(([input]) => (input as { requestClass: string }).requestClass === "interactive")).toBe(true);
    expect(provider.getCredential).toHaveBeenCalledTimes(3);
    expect(requests.map((request) => request.url)).toEqual(Array(3).fill("https://relay.example/v1/chat/completions"));
    for (const request of requests) {
      expect(request.headers.get("authorization")).toBe("Bearer funded-token");
      expect(request.headers.get("x-matrix-funded-claim-key")).toBe(`compose-${TURN}`);
      expect(request.body.tools.map((tool: { function: { name: string } }) => tool.function.name)).toHaveLength(8);
    }
    expect(value.views.catalog).toHaveBeenCalledTimes(1);
    expect(requests[2]!.body.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1" });
  });

  it("maps a used-up budget to no_budget and cancels the request when the turn stops", async () => {
    const { provider } = funded();
    const route = { runner: "funded" as const, api: "anthropic-messages" as const, modelId: "claude-haiku-5", maxOutputTokens: 4_096 };
    const base = { route, turnId: TURN, system: "s", prompt: "p", tools: blackboardToolDefinitions(deps()), provider: provider as never };
    await expect(runFundedComposeTurn({ ...base, signal: new AbortController().signal, fetchImpl: (async () => json({}, { status: 402 })) as never }))
      .rejects.toEqual(new ComposeModelError("no_budget"));

    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const pending = runFundedComposeTurn({ ...base, signal: controller.signal, fetchImpl: ((_url: string, init: RequestInit) => {
      seen = init.signal!;
      return new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    }) as never });
    await until(() => seen !== undefined);
    controller.abort();
    await expect(pending).rejects.toBeDefined();
    expect(seen!.aborted).toBe(true);
  });
});

describe("own-subscription compose turns", () => {
  let harness: Harness | undefined;
  afterEach(async () => {
    await harness?.close();
    vi.clearAllMocks();
  });

  it("run through the kernel with the owner's key and take no Matrix hold", async () => {
    const { provider, admission } = funded();
    const runner = createComposeRunner({ homePath: "/home/matrix/home", env: {}, funded: { provider: provider as never, admission: admission as never } });
    await runner({ route: { runner: "kernel", api: "anthropic-messages", modelId: SONNET, maxOutputTokens: 8_192 }, turnId: TURN, deps: deps(), system: "s", prompt: "p", signal: new AbortController().signal });
    expect(credentials.buildKernelCredentialLaunch).toHaveBeenCalledWith("/home/matrix/home", {}, "owner_anthropic_key", undefined, { requestClass: "interactive" });
    expect(kernel.runComposeKernelTurn).toHaveBeenCalledWith(expect.objectContaining({ model: SONNET, env: { ANTHROPIC_API_KEY: "owner-key", PATH: "/usr/bin" } }));
    expect(provider.getCredential).not.toHaveBeenCalled();
    expect(admission.run).not.toHaveBeenCalled();
  });

  it("never read the Matrix AI budget when the turn runs on the owner's key", async () => {
    const summary = fundingSummary(0);
    harness = await createHarness({ snapshot: snapshot(["owner_key"]), funded: { summary } });
    const { turnId } = await harness.compose.start({ ownerId: OWNER, principal: PRINCIPAL, text: "Rename", model: "auto", context: {} });
    await until(() => harness!.compose.get(OWNER, turnId)?.status === "done");
    expect(summary.getFundingSummary).not.toHaveBeenCalled();
    expect(harness.runs[0]!.route.runner).toBe("kernel");
  });
});

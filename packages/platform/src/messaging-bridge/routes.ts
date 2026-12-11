import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  MESSAGING_BRIDGE_FIELD_VALUE_MAX,
  MESSAGING_BRIDGE_PLATFORM_BASE_PATH,
  MESSAGING_BRIDGE_STEP_WAIT_MS,
  MessagingBridgeLoginCancelRequestSchema,
  MessagingBridgeLoginFlowsResponseSchema,
  MessagingBridgeLoginProgressSchema,
  MessagingBridgeLoginStartRequestSchema,
  MessagingBridgeLoginStepRequestSchema,
  MessagingBridgeLoginsResponseSchema,
  MessagingBridgeLogoutRequestSchema,
  MessagingBridgeNetworkSchema,
  MessagingBridgeSessionSchema,
  type MessagingBridgeLoginStep,
  type MessagingBridgeNetwork,
} from "@matrix-os/contracts/messaging-bridge";
import { HANDLE_PATTERN } from "../platform-route-utils.js";
import type { MessagingBridgeMachineCredential } from "./machine-auth.js";
import { configuredNetworks, type MessagingBridgeConfig, type MessagingBridgeHostConfig } from "./config.js";
import { MessagingBridgeHttpError, describeForLog, mapErrorToResponse, respondWithError, type MessagingBridgeLogger } from "./errors.js";
import { BRIDGE_LONG_POLL_TIMEOUT_MS, createBridgeHostClient, createSynapseAdmin } from "./host-client.js";
import { deriveMatrixUserId, type MessagingBridgeIdentityStore } from "./identity.js";
import { startLoginSweeper, type AbandonedLogin, type MessagingBridgeLoginStore } from "./login-store.js";
import { DIALOG_LOGIN_FLOWS, createProvisioningAdapter } from "./provisioning-adapter.js";
import type { NormalizedStep, PendingNativeStep } from "./step-normalizer.js";
import type { MessagingBridgeSwitch } from "./switch.js";

/**
 * `/internal/messaging-bridge/*` (spec 2701): sessions and login flows for an owner's gateway, which
 * authenticates with its machine-bound runtime credential; the owner always comes from that. No message content.
 */
/** One device per owner, so send transaction ids stay deduplicated across token refreshes. */
export const MESSAGING_BRIDGE_SESSION_DEVICE_ID = "MATRIXOS_GATEWAY";
/** At most 12 fields of contract-maximum values plus ids; escaped or multi-byte values near the maximum do not fit. */
const STEP_BODY_LIMIT_BYTES = 12 * (MESSAGING_BRIDGE_FIELD_VALUE_MAX + 128 + 6) + 512;
const SMALL_BODY_LIMIT_BYTES = 1024;
const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{16,512}$/;
const MACHINE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const RUNTIME_SLOT_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

type Env = { Variables: { messagingBridgeOwner: string } };

export interface MessagingBridgeRouteDeps {
  config: MessagingBridgeConfig;
  /** Verifies the machine-bound bearer for a handle's current machine and returns the owner's Clerk id. */
  authenticateMachine(input: MessagingBridgeMachineCredential): Promise<string | null>;
  /** The `messaging-bridge` rollout flag for an allowlisted owner; never throws, false when unknown. */
  enabledFor: MessagingBridgeSwitch;
  /** Absent when the bridge host is unconfigured or its tables could not be bootstrapped. */
  identities?: MessagingBridgeIdentityStore;
  /** Pending logins shared by every platform instance; present whenever `identities` is. */
  logins?: MessagingBridgeLoginStore;
  fetchImpl: typeof fetch;
  log: MessagingBridgeLogger;
  now?: () => number;
  stepWaitMs?: number;
}

const ProgressInput = (loginProcessId: string, step: MessagingBridgeLoginStep) => MessagingBridgeLoginProgressSchema.parse({ loginProcessId, step });

export function createMessagingBridgeRoutes(deps: MessagingBridgeRouteDeps): { routes: Hono<Env>; shutdown(): void } {
  const now = deps.now ?? Date.now;
  const { log } = deps;
  const host = deps.config.host;
  const client = host ? createBridgeHostClient({ hostUrl: host.hostUrl, gateSecret: host.gateSecret, fetchImpl: deps.fetchImpl }) : undefined;
  const synapse = host && client ? createSynapseAdmin(client, host.adminToken, host.appserviceToken) : undefined;
  const adapter = host && client
    ? createProvisioningAdapter({ client, stepWaitMs: deps.stepWaitMs ?? MESSAGING_BRIDGE_STEP_WAIT_MS, secretFor: network => host.provisioningSecrets[network]! })
    : undefined;
  const logins = deps.logins;
  // Expired or evicted flows are cancelled at the bridge best-effort; the bridge also times them out itself.
  function cancelAbandoned(abandoned: AbandonedLogin[]) {
    if (!adapter) return;
    for (const login of abandoned) {
      void adapter.cancelLogin(login.network, login.userId, login.processId).catch((error: unknown) => {
        log.warn("[messaging-bridge] abandoned login cancel failed", { network: login.network, ...describeForLog(error) });
      });
    }
  }
  const stopSweeper = logins
    ? startLoginSweeper(async () => {
      try {
        const expired = await logins.sweep(now());
        for (const login of expired) if (login.logoutUnconfirmed) log.error("[messaging-bridge] gave up logging out a cancelled login", { network: login.network });
        cancelAbandoned(expired);
        for (const login of await logins.unconfirmedCancels(now())) await finishCancel(login.network, login.ownerId, login.processId, login.userId);
      } catch (error: unknown) {
        log.warn("[messaging-bridge] login sweep failed", describeForLog(error));
      }
    })
    : () => undefined;

  const app = new Hono<Env>().basePath(MESSAGING_BRIDGE_PLATFORM_BASE_PATH);
  const tooLarge = (c: Context) => respondWithError(c, "invalid_request", 413);
  const stepLimit = bodyLimit({ maxSize: STEP_BODY_LIMIT_BYTES, onError: tooLarge });
  const smallLimit = bodyLimit({ maxSize: SMALL_BODY_LIMIT_BYTES, onError: tooLarge });

  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    const [handle, machineId, runtimeSlot] = ["x-matrix-handle", "x-matrix-machine-id", "x-matrix-runtime-slot"].map(name => c.req.header(name));
    const authorization = c.req.header("authorization");
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
    if (!handle || !HANDLE_PATTERN.test(handle) || !token || !TOKEN_PATTERN.test(token) || !machineId || !MACHINE_ID_PATTERN.test(machineId)
      || !runtimeSlot || !RUNTIME_SLOT_PATTERN.test(runtimeSlot)) return respondWithError(c, "unauthorized");
    let ownerId: string | null;
    try {
      ownerId = await deps.authenticateMachine({ handle, machineId, runtimeSlot, token });
    } catch (error: unknown) {
      return mapErrorToResponse(c, error, log, "authenticate");
    }
    if (!ownerId) return respondWithError(c, "unauthorized");
    if (!deps.config.allowedHandles.has(handle) || !await deps.enabledFor(ownerId)) return respondWithError(c, "not_enabled");
    if (!host || !deps.identities || !logins) return respondWithError(c, "misconfigured");
    c.set("messagingBridgeOwner", ownerId);
    await next();
  });

  /** Run a handler; typed errors map to fixed bodies, body-limit errors reach `bodyLimit`. */
  function guarded(stage: string, handler: (c: Context<Env>, host: MessagingBridgeHostConfig) => Promise<Response>) {
    return async (c: Context<Env>) => {
      try {
        return await handler(c, host!);
      } catch (error: unknown) {
        if (error instanceof Error && error.name === "BodyLimitError") throw error;
        return mapErrorToResponse(c, error, log, stage);
      }
    };
  }

  async function readBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
    let text: string;
    try {
      text = await c.req.text();
    } catch (error: unknown) {
      if (error instanceof Error && error.name === "BodyLimitError") throw error;
      throw new MessagingBridgeHttpError("invalid_request", { stage: "read_body" }, { cause: error });
    }
    let value: unknown = {};
    if (text.trim()) {
      try {
        value = JSON.parse(text);
      } catch (error: unknown) {
        if (!(error instanceof SyntaxError)) throw error;
        throw new MessagingBridgeHttpError("invalid_request", { stage: "parse_body" });
      }
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new MessagingBridgeHttpError("invalid_request", { stage: "validate_body" });
    return parsed.data;
  }

  function networkParam(c: Context, hostConfig: MessagingBridgeHostConfig): MessagingBridgeNetwork {
    const parsed = MessagingBridgeNetworkSchema.safeParse(c.req.param("network"));
    if (!parsed.success) throw new MessagingBridgeHttpError("invalid_request", { stage: "network_param" });
    if (!hostConfig.provisioningSecrets[parsed.data]) throw new MessagingBridgeHttpError("misconfigured", { stage: "network_secret", network: parsed.data });
    return parsed.data;
  }

  async function ownerUserId(c: Context<Env>, hostConfig: MessagingBridgeHostConfig): Promise<string> {
    const ownerId = c.get("messagingBridgeOwner");
    return deps.identities!.ensure(ownerId, deriveMatrixUserId(hostConfig.userIdKey, ownerId, hostConfig.serverName));
  }

  /**
   * Stores a pending step (`revision` absent: a new process from start) or ends the flow. A step that lost
   * a race with a cancel, another step or expiry is refused, never recreated; a cancel wins over a completion.
   */
  async function record(processId: string, ownerId: string, network: MessagingBridgeNetwork, userId: string,
    result: NormalizedStep | { vanished: string[] }, revision?: number, prior?: { ids: string[]; live: string[] }): Promise<MessagingBridgeLoginStep> {
    if (!("vanished" in result) && result.kind === "pending") {
      const next = { ownerId, network, userId, pending: result.pending };
      if (revision === undefined) cancelAbandoned(await logins!.create(processId, { ...next, priorLoginIds: prior?.ids, liveLoginIds: prior?.live }, now()));
      else if (!(await logins!.advance(processId, next, revision, now()))) {
        throw new MessagingBridgeHttpError("conflict", { stage: "login_step", network, write: "stale" });
      }
      return result.pending.step;
    }
    let ended = "vanished" in result ? undefined : result;
    if (revision !== undefined) {
      // bridgev2 forgets a process once its login commits, so a vanished one is matched against the owner's logins.
      const evidence = "vanished" in result ? { candidates: result.vanished } : ended?.step.type === "complete" ? { loginId: ended.step.loginId } : {};
      const settled = await logins!.settle(processId, ownerId, network, now(), revision, evidence);
      if (settled.outcome === "cancelled") {
        await logoutCancelled(network, ownerId, processId, userId, settled.logout);
        throw new MessagingBridgeHttpError("conflict", { stage: "login_step", network, write: "cancelled" });
      }
      if (settled.outcome === "stale") throw new MessagingBridgeHttpError("conflict", { stage: "login_step", network, write: "stale" });
      ended ??= settled.loginId !== undefined
        ? { kind: "terminal", step: { type: "complete", loginId: settled.loginId } }
        : { kind: "terminal", step: { type: "failed", reason: "expired" }, reason: "404:M_NOT_FOUND" };
    }
    if (!ended) throw new MessagingBridgeHttpError("bridge_unavailable", { stage: "login_step", network });
    if (ended.step.type === "failed") log.warn("[messaging-bridge] login flow ended", { network, reason: ended.reason ?? ended.step.reason });
    return ended.step;
  }

  /** The owner's connected logins on a network; undefined when the bridge cannot list them. */
  async function linkedLoginIds(network: MessagingBridgeNetwork, userId: string): Promise<string[] | undefined> {
    try {
      return (await adapter!.listLogins(network, userId)).filter(login => login.state === "connected" || login.state === "connecting").map(login => login.loginId);
    } catch (error: unknown) {
      if (!(error instanceof MessagingBridgeHttpError)) throw error;
      log.warn("[messaging-bridge] login lookup failed", { network, ...describeForLog(error) });
      return undefined;
    }
  }

  /** Logs out a cancelled process's login; until that succeeds its row stays `cancelling` for the sweeper. */
  async function logoutCancelled(network: MessagingBridgeNetwork, ownerId: string, processId: string, userId: string, loginId: string | undefined) {
    if (loginId === undefined) return;
    try {
      await adapter!.logout(network, userId, loginId);
    } catch (error: unknown) {
      if (!(error instanceof MessagingBridgeHttpError)) throw error;
      log.warn("[messaging-bridge] logout of a cancelled login failed", { network, ...describeForLog(error) });
      return;
    }
    await logins!.settle(processId, ownerId, network, now(), "cancel", { candidates: [] });
  }

  /** Stops a cancelled process and logs out the login it produced; an unconfirmed one stays for the sweeper. */
  async function finishCancel(network: MessagingBridgeNetwork, ownerId: string, processId: string, userId: string) {
    try {
      const stopped = await adapter!.cancelLogin(network, userId, processId);
      const candidates = stopped ? [] : await linkedLoginIds(network, userId);
      if (candidates === undefined) return;
      const settled = await logins!.settle(processId, ownerId, network, now(), "cancel", { candidates });
      if (settled.outcome === "cancelled") await logoutCancelled(network, ownerId, processId, userId, settled.logout);
    } catch (error: unknown) {
      if (!(error instanceof MessagingBridgeHttpError)) throw error;
      log.warn("[messaging-bridge] login cancel failed", { network, ...describeForLog(error) });
    }
  }

  function checkFields(pending: PendingNativeStep, fields: Record<string, string> | undefined) {
    if (pending.nativeType === "display_and_wait") {
      if (fields !== undefined) throw new MessagingBridgeHttpError("invalid_request", { stage: "fields_on_wait_step" });
      return;
    }
    if (!fields) throw new MessagingBridgeHttpError("invalid_request", { stage: "missing_fields" });
    const declared = new Set(pending.fieldIds.map(field => field.id));
    const unknown = Object.keys(fields).some(key => !declared.has(key));
    const missing = pending.fieldIds.some(field => field.required && !fields[field.id]?.trim());
    const invalidChoice = pending.fieldIds.some(field => field.options && fields[field.id] !== undefined && !field.options.includes(fields[field.id]!));
    if (unknown || missing || invalidChoice) throw new MessagingBridgeHttpError("invalid_request", { stage: "field_mismatch" });
  }

  app.post("/session", smallLimit, guarded("session", async (c, hostConfig) => {
    const userId = await ownerUserId(c, hostConfig);
    await synapse!.ensureUser(userId);
    const { accessToken, deviceId } = await synapse!.loginOnDevice(userId, MESSAGING_BRIDGE_SESSION_DEVICE_ID);
    const session = MessagingBridgeSessionSchema.safeParse({
      homeserverUrl: hostConfig.hostUrl,
      userId,
      accessToken,
      deviceId,
      networks: configuredNetworks(hostConfig),
    });
    if (!session.success) throw new MessagingBridgeHttpError("bridge_unavailable", { stage: "session", shape: "invalid" });
    return c.json(session.data);
  }));

  app.get("/:network/login/flows", guarded("login_flows", async (c, hostConfig) => {
    const network = networkParam(c, hostConfig);
    const flows = await adapter!.listFlows(network, await ownerUserId(c, hostConfig));
    return c.json(MessagingBridgeLoginFlowsResponseSchema.parse({ flows }));
  }));

  app.post("/:network/login/start", smallLimit, guarded("login_start", async (c, hostConfig) => {
    const network = networkParam(c, hostConfig);
    const body = await readBody(c, MessagingBridgeLoginStartRequestSchema);
    if (body.flowId !== undefined && !DIALOG_LOGIN_FLOWS[network].includes(body.flowId)) {
      throw new MessagingBridgeHttpError("invalid_request", { stage: "login_start", network, flow: "not_offered" });
    }
    const ownerId = c.get("messagingBridgeOwner");
    if (!(await logins!.tryStart(ownerId, now()))) throw new MessagingBridgeHttpError("rate_limited", { stage: "login_start", network });
    const userId = await ownerUserId(c, hostConfig);
    const flowId = body.flowId ?? (await adapter!.listFlows(network, userId))[0]?.id;
    if (!flowId) throw new MessagingBridgeHttpError("bridge_unavailable", { stage: "login_start", network, flows: 0 });
    // max_logins is 1 per network: an existing login (e.g. after BAD_CREDENTIALS) is re-linked in place.
    const ids = await adapter!.listLoginIds(network, userId);
    // A login needing a re-link that reconnects is this process's result; one already live never is (unknown: all live).
    const live = ids.length ? await linkedLoginIds(network, userId) ?? ids : [];
    const started = await adapter!.startLogin(network, userId, flowId, ids[0]);
    return c.json(ProgressInput(started.processId, await record(started.processId, ownerId, network, userId, started.result, undefined, { ids, live })));
  }));

  app.post("/:network/login/step", stepLimit, guarded("login_step", async (c, hostConfig) => {
    const network = networkParam(c, hostConfig);
    const body = await readBody(c, MessagingBridgeLoginStepRequestSchema);
    const ownerId = c.get("messagingBridgeOwner");
    const { record: process, abandoned } = await logins!.get(body.loginProcessId, ownerId, network, now());
    if (abandoned) cancelAbandoned([abandoned]);
    if (!process) throw new MessagingBridgeHttpError("not_found", { stage: "login_step", network });
    if (process.pending.stepId !== body.stepId) throw new MessagingBridgeHttpError("conflict", { stage: "login_step", network });
    checkFields(process.pending, body.fields);
    // Lease the step while it is at the bridge: an overlapping retry is refused and the end is fenced by the lease revision.
    const idle = { ...process, pending: { ...process.pending, inFlightUntil: undefined } };
    if ((process.pending.inFlightUntil ?? 0) > now()
      || !(await logins!.advance(body.loginProcessId, { ...idle, pending: { ...idle.pending, inFlightUntil: now() + BRIDGE_LONG_POLL_TIMEOUT_MS + 5_000 } }, process.revision, now()))) {
      throw new MessagingBridgeHttpError("conflict", { stage: "login_step", network, write: "in_flight" });
    }
    const outcome = await adapter!.submitStep(network, process.userId, body.loginProcessId, process.pending, body.fields, c.req.raw.signal)
      .catch(async (error: unknown) => {
        // Release the lease at once; a newer step or a cancel keeps its own write.
        await logins!.advance(body.loginProcessId, idle, process.revision + 1, now());
        throw error;
      });
    if (outcome.kind === "still_waiting") {
      if (!(await logins!.advance(body.loginProcessId, idle, process.revision + 1, now()))) {
        throw new MessagingBridgeHttpError("conflict", { stage: "login_step", network, write: "stale" });
      }
      return c.json(ProgressInput(body.loginProcessId, process.pending.step));
    }
    let result: NormalizedStep | { vanished: string[] } = outcome.kind === "process_gone" ? { vanished: [] } : outcome.result;
    if (outcome.kind === "process_gone") {
      const vanished = await linkedLoginIds(network, process.userId);
      if (!vanished) {
        // Without the owner's logins the outcome is unknown: keep the process for another poll.
        await logins!.advance(body.loginProcessId, idle, process.revision + 1, now());
        throw new MessagingBridgeHttpError("bridge_unavailable", { stage: "login_step", network, lookup: "failed" });
      }
      result = { vanished };
    }
    return c.json(ProgressInput(body.loginProcessId, await record(body.loginProcessId, ownerId, network, process.userId, result, process.revision + 1)));
  }));

  /** Idempotent: only the caller's own process is cancelled, on any instance; a completed one is logged out. */
  app.post("/:network/login/cancel", smallLimit, guarded("login_cancel", async (c, hostConfig) => {
    const network = networkParam(c, hostConfig);
    const body = await readBody(c, MessagingBridgeLoginCancelRequestSchema);
    const ownerId = c.get("messagingBridgeOwner");
    const process = await logins!.cancel(body.loginProcessId, ownerId, network, now());
    if (process) await finishCancel(network, ownerId, body.loginProcessId, process.userId);
    return c.json({ ok: true as const });
  }));

  app.get("/:network/logins", guarded("logins", async (c, hostConfig) => {
    const network = networkParam(c, hostConfig);
    const logins = await adapter!.listLogins(network, await ownerUserId(c, hostConfig));
    return c.json(MessagingBridgeLoginsResponseSchema.parse({ logins }));
  }));

  app.post("/:network/logout", smallLimit, guarded("logout", async (c, hostConfig) => {
    const network = networkParam(c, hostConfig);
    const body = await readBody(c, MessagingBridgeLogoutRequestSchema);
    // "all" is a bridge wildcard that would log out every account at once.
    if (body.loginId === "all") throw new MessagingBridgeHttpError("invalid_request", { stage: "logout_all" });
    await adapter!.logout(network, await ownerUserId(c, hostConfig), body.loginId);
    return c.json({ ok: true as const });
  }));

  app.all("*", c => respondWithError(c, "not_found"));

  return {
    routes: app,
    /** Pending logins live in Postgres and survive this instance; only the sweeper stops. */
    shutdown() {
      stopSweeper();
    },
  };
}

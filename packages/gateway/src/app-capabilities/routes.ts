import { randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { AppCapabilityRequestSchema, MAX_APP_CAPABILITY_BYTES } from "@matrix-os/contracts";
import { BotIntegrationError, type BotIntegrationClient } from "../bots/integration-client.js";
import { gmailDraftTooLarge } from "../integrations/gmail-compose.js";
import { validateActionParams } from "../integrations/parameter-validation.js";
import { getAction } from "../integrations/registry.js";
import { appCapabilityActionAllowed, appCapabilityIntegrationsAvailable, appCapabilityServiceAllowed,
  nativeGmailAppActionAllowed, readAppCapabilityAccess, type AppCapabilityAccess } from "./policy.js";

interface Options {
  homePath: string;
  ownerIds: readonly string[];
  resolveOwner: (context: Context) => string | null;
  integrations: Pick<BotIntegrationClient, "inventory" | "describe" | "callAppAction" | "reportAppGrant"> | null;
  aiAllowed: (app: string) => Promise<boolean>;
}

const failures = {
  missing: { error: "Integration account unavailable" },
  ambiguous: { error: "Choose an integration account" },
  denied: { error: "App integration access denied" },
  invalid: { error: "Invalid integration request" },
  unavailable: { error: "App integrations are unavailable" },
  conflict: { error: "This item changed. Reload it and try again.", code: "conflict" },
  tooLarge: { error: "This draft is too large. Remove attachments or shorten it.", code: "too_large" },
  // An earlier send of this draft version got no reply from Gmail. It is not sent again.
  send_uncertain: { error: "This message may already have been sent. Check Sent before sending it again.", code: "send_uncertain" },
} as const;

/** All shells use this owner-authorized app contract, including production VPSes. */
export function createAppCapabilityRoutes(options: Options): Hono {
  const routes = new Hono();
  let inFlight = 0;
  let windowStart = 0;
  let requests = 0;
  // Signed Gmail claims carry this process's identity and a revision that rises whenever an app's resolved
  // grant changes. At most 128 apps are remembered; an evicted app gets a newer revision when it returns.
  const grantSource = randomUUID();
  const grants = new Map<string, { digest: string; revision: number }>();
  let revisions = 0;
  const grantRevision = (app: string, access: AppCapabilityAccess | null): number => {
    const digest = JSON.stringify(access);
    const known = grants.get(app);
    if (known?.digest === digest) return known.revision;
    grants.delete(app);
    if (grants.size >= 128) grants.delete(grants.keys().next().value!);
    grants.set(app, { digest, revision: ++revisions });
    return revisions;
  };
  routes.post("/", bodyLimit({ maxSize: MAX_APP_CAPABILITY_BYTES }), async context => {
    const owner = options.resolveOwner(context);
    if (!owner || !options.ownerIds.includes(owner)) return context.json(failures.denied, 403);
    let body: unknown;
    try { body = await context.req.json(); }
    catch (error: unknown) {
      if (error instanceof Error && error.name === "BodyLimitError") return context.json({ error: "Request too large" }, 413);
      if (!(error instanceof SyntaxError)) console.warn("[app-capabilities] invalid body", error instanceof Error ? error.name : "UnknownError");
      return context.json(failures.invalid, 400);
    }
    const parsed = AppCapabilityRequestSchema.safeParse(body);
    if (!parsed.success) return context.json(failures.invalid, 400);
    const { app, input } = parsed.data;
    const now = Date.now();
    if (now - windowStart >= 60_000) { windowStart = now; requests = 0; }
    if (requests >= 120 || inFlight >= 8) return context.json({ error: "App integrations are busy" }, 429);
    requests++; inFlight++;
    try {
      const access = await readAppCapabilityAccess(options.homePath, app);
      if (input.kind === "capabilities") return context.json({
        version: 1,
        integrations: Boolean(options.integrations && appCapabilityIntegrationsAvailable(access)),
        ai: await options.aiAllowed(app),
      });
      if (!access || (input.kind !== "integrations.list" && !appCapabilityServiceAllowed(access, input.service))) return context.json(failures.denied, 403);
      if (!options.integrations) return context.json(failures.unavailable, 503);
      if (input.kind === "integrations.call" && !appCapabilityActionAllowed(access, input.service, input.action)) return context.json(failures.denied, 403);
      const signal = AbortSignal.any([context.req.raw.signal, AbortSignal.timeout(30_000)]);
      {
        signal.throwIfAborted();
        const client = options.integrations;
        if (input.kind === "integrations.list") {
          const connections = await client.inventory(owner, signal);
          return context.json({ services: connections.filter(row => appCapabilityServiceAllowed(access, row.service)).map(row => ({
            service: row.service, account_label: row.label, status: "active",
          })) });
        }
        const actions = await client.describe(owner, { service: input.service, readOnly: false }, signal);
        const allowed = actions.filter(action => appCapabilityActionAllowed(access, input.service, action.id));
        if (input.kind === "integrations.describe") return context.json({
          service: input.service, name: input.service, actions: allowed.map(({ id, description, risk, params }) => ({ id, description, risk, params })),
        });
        const action = allowed.find(action => action.id === input.action);
        if (!action) return context.json(failures.unavailable, 503);
        const params = input.params ?? {};
        // The serialized catalog carries field metadata. Apply the Gmail schema's
        // cross-field and encoded URL checks here as well as on the platform.
        const gmailAction = input.service === "gmail" ? getAction("gmail", input.action) : undefined;
        // Encoding can grow a draft past the transport after it fits the request; say so before admission.
        if (gmailAction && gmailDraftTooLarge(input.action, params)) return context.json(failures.tooLarge, 413);
        // Runtime catalog is authoritative; never ignore caller filters or guess aliases.
        if (Object.keys(params).some(key => !Object.hasOwn(action.params, key))
          || !validateActionParams(action, params).valid
          || gmailAction && !validateActionParams(gmailAction, params).valid) return context.json(failures.invalid, 400);
        const accounts = (await client.inventory(owner, signal)).filter(row => row.service === input.service
          && (input.label === undefined || row.label === input.label));
        if (accounts.length === 0) return context.json(failures.missing, 404);
        if (accounts.length !== 1) return context.json(failures.ambiguous, 409);
        // Authorization may change during discovery or an account lookup.
        const current = await readAppCapabilityAccess(options.homePath, app);
        if (!appCapabilityActionAllowed(current, input.service, input.action)) return context.json(failures.denied, 403);
        const account = accounts[0]!;
        const nativeGmail = input.service === "gmail" && account.connectionMethod === "matrix";
        if (nativeGmail && !nativeGmailAppActionAllowed(current, input.action)) {
          return context.json(failures.denied, 403);
        }
        signal.throwIfAborted();
        const readGrant = () => readAppCapabilityAccess(options.homePath, app).catch((error: unknown) => {
          console.warn("[app-capabilities] Gmail grant unavailable", error instanceof Error ? error.name : "UnknownError");
          return null;
        });
        const grant = nativeGmail ? { appId: app, grantSource, grantRevision: grantRevision(app, current) } : undefined;
        const settled = new AbortController(), undelivered = new AbortController();
        // The platform cannot read this runtime's grant. While the signed call is in flight, report a changed
        // grant so the platform refuses the call's next Gmail request. The report skips the call queue, has
        // reserved capacity on the platform, and is retried for up to five seconds. If it still cannot be
        // delivered the call itself is cancelled, which the platform also checks before each Gmail request.
        if (grant) void (async () => {
          while (!settled.signal.aborted) {
            await new Promise(resolve => setTimeout(resolve, 100));
            const latest = grantRevision(app, await readGrant());
            if (settled.signal.aborted || latest === grant.grantRevision) continue;
            return client.reportAppGrant(owner, { ...grant, grantRevision: latest }, AbortSignal.timeout(5_000));
          }
        })().catch((error: unknown) => {
          console.warn("[app-capabilities] Gmail grant report failed; cancelling the call", error instanceof Error ? error.name : "UnknownError");
          undelivered.abort();
        });
        const result = await client.callAppAction(owner, {
          service: input.service, action: input.action, label: account.label,
          connectionId: account.connectionId, params, read: action.risk === "read",
          ...(grant ? { processingClaim: { ownerId: owner, googleAccountId: account.connectionId, ...grant } } : {}),
        }, grant ? AbortSignal.any([signal, undelivered.signal]) : signal).finally(() => settled.abort());
        if (input.service === "gmail") {
          // A request already at Gmail when the grant changed still completes. Withhold its result here.
          const accessAtRelease = await readGrant();
          const stillAllowed = nativeGmail ? nativeGmailAppActionAllowed(accessAtRelease, input.action)
            : appCapabilityActionAllowed(accessAtRelease, input.service, input.action);
          if (!stillAllowed) {
            if (action.risk === "read") return context.json(failures.denied, 403);
            return context.json({ service: input.service, action: input.action, data: { status: "completed", resultWithheld: true } });
          }
        }
        return context.json({ ...result, service: input.service, action: input.action });
      }
    } catch (error: unknown) {
      console.warn("[app-capabilities] request failed", error instanceof Error ? error.name : "UnknownError");
      if (error instanceof BotIntegrationError) {
        if (error.effectUnknown) return context.json({ error: "Integration result is uncertain. Check the service before retrying." }, 502);
        if (error.code === "resync_required") return context.json({
          error: "Mailbox history expired. Run a bounded resync before continuing.",
          code: "gmail_history_expired", resync_required: true,
        }, 409);
        if (error.code === "conflict") return context.json(failures.conflict, 412);
        const status = error.code === "ambiguous" || error.code === "send_uncertain" ? 409 : error.code === "missing" ? 404
          : error.code === "denied" ? 403 : error.code === "invalid" ? 400 : 503;
        return context.json(failures[error.code], status);
      }
      return context.json(failures.unavailable, 503);
    } finally { inFlight--; }
  });
  return routes;
}

import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { AppCapabilityRequestSchema, MAX_APP_CAPABILITY_BYTES } from "@matrix-os/contracts";
import { BotIntegrationError, type BotIntegrationClient } from "../bots/integration-client.js";
import { gmailDraftTooLarge } from "../integrations/gmail-compose.js";
import { validateActionParams } from "../integrations/parameter-validation.js";
import { getAction } from "../integrations/registry.js";
import { appCapabilityActionAllowed, appCapabilityIntegrationsAvailable, appCapabilityServiceAllowed,
  nativeGmailAppActionAllowed, readAppCapabilityAccess } from "./policy.js";

interface Options {
  homePath: string;
  ownerIds: readonly string[];
  resolveOwner: (context: Context) => string | null;
  integrations: Pick<BotIntegrationClient, "inventory" | "describe" | "callAppAction"> | null;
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
} as const;

/** All shells use this owner-authorized app contract, including production VPSes. */
export function createAppCapabilityRoutes(options: Options): Hono {
  const routes = new Hono();
  let inFlight = 0;
  let windowStart = 0;
  let requests = 0;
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
        const result = await client.callAppAction(owner, {
          service: input.service, action: input.action, label: account.label,
          connectionId: account.connectionId, params, read: action.risk === "read",
          ...(nativeGmail ? { processingClaim: { ownerId: owner, googleAccountId: account.connectionId, appId: app } } : {}),
        }, signal);
        if (input.service === "gmail") {
          // A grant revoked between signing and provider dispatch is invisible
          // to the platform for this one call. Withhold its result on this gateway.
          const accessAtRelease = await readAppCapabilityAccess(options.homePath, app).catch((error: unknown) => {
            console.warn("[app-capabilities] Gmail grant unavailable at release", error instanceof Error ? error.name : "UnknownError");
            return null;
          });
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
        const status = error.code === "ambiguous" ? 409 : error.code === "missing" ? 404
          : error.code === "denied" ? 403 : error.code === "invalid" ? 400 : 503;
        return context.json(failures[error.code], status);
      }
      return context.json(failures.unavailable, 503);
    } finally { inFlight--; }
  });
  return routes;
}

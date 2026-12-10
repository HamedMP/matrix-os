import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { AppCapabilityRequestSchema, MAX_APP_CAPABILITY_BYTES } from "@matrix-os/contracts";
import { BotIntegrationError, BotIntegrationNotSentError, type BotIntegrationClient } from "../bots/integration-client.js";
import { validateActionParams } from "../integrations/parameter-validation.js";
import { BotBrokerActionError } from "../bots/broker-actions.js";
import { RabbitError } from "../rabbits/errors.js";
import type { EmployeeMailboxes } from "../rabbits/mailboxes.js";
import { isPublicationPending, PUBLICATION_PENDING } from "../store/publication-settlement.js";
import { isTrustedFirstPartyApp, appCapabilityActionAllowed, appCapabilityIntegrationsAvailable, appCapabilityServiceAllowed, readAppCapabilityAccess } from "./policy.js";

interface Options {
  homePath: string;
  ownerIds: readonly string[];
  employeeMail?: () => EmployeeMailboxes | undefined;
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
} as const;
/** The app's Store install or update is not settled yet (isPublicationPending). */
const pendingPublication = { error: "This app is still being installed or updated", code: PUBLICATION_PENDING } as const;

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
      // A Store install or update of this app that is not settled may still be taken back: until
      // then the app acts on nothing, whatever its grant says (the grant is part of what comes back).
      if (await isPublicationPending(options.homePath, app)) return context.json(pendingPublication, 409);
      const access = await readAppCapabilityAccess(options.homePath, app);
      if (input.kind === "capabilities") return context.json({
        version: 1,
        integrations: Boolean(options.integrations && appCapabilityIntegrationsAvailable(access)),
        ai: await options.aiAllowed(app),
      });
      if (input.kind === "employeeMail.list" || input.kind === "employeeMail.inbox") {
        if (app !== "mail" || !access || !await isTrustedFirstPartyApp(options.homePath, app)) return context.json(failures.denied, 403);
        const mail = options.employeeMail?.();
        if (!mail) return input.kind === "employeeMail.list" ? context.json({ mailboxes: [] }) : context.json(failures.unavailable, 503);
        const allowed = (service: string, policy: typeof access) => ["mailbox_identities", ...(service === "gmail"
          ? ["list_messages", "get_message"] : ["employee_inbox", "employee_sent"])].every(action => appCapabilityActionAllowed(policy, service, action));
        if (input.kind === "employeeMail.list") return context.json({ mailboxes: (await mail.list(owner)).flatMap(row =>
          row.binding && allowed(row.binding.service, access) ? [{ rabbitId: row.id, name: row.name, revision: row.revision, address: row.binding.address }] : []) });
        const state = await mail.current(owner, input.rabbitId);
        if (!state?.binding || !allowed(state.binding.service, access) || state.revision !== input.revision) return context.json(failures.denied, 403);
        const service = state.binding.service;
        const signal = AbortSignal.any([context.req.raw.signal, AbortSignal.timeout(30_000)]);
        return context.json(await mail.execute(owner, input.rabbitId, state.revision, null, signal, async () => {
          const current = await readAppCapabilityAccess(options.homePath, app);
          if (!current || !allowed(service, current) || !await isTrustedFirstPartyApp(options.homePath, app)) throw new BotIntegrationError("denied");
        }));
      }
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
        // Runtime catalog is authoritative; never ignore caller filters or guess aliases.
        if (Object.keys(params).some(key => !Object.hasOwn(action.params, key))
          || !validateActionParams(action, params).valid) return context.json(failures.invalid, 400);
        const accounts = (await client.inventory(owner, signal)).filter(row => row.service === input.service
          && (input.label === undefined || row.label === input.label));
        if (accounts.length === 0) return context.json(failures.missing, 404);
        if (accounts.length !== 1) return context.json(failures.ambiguous, 409);
        // Authorization may change during discovery or an account lookup.
        const current = await readAppCapabilityAccess(options.homePath, app);
        if (!appCapabilityActionAllowed(current, input.service, input.action)) return context.json(failures.denied, 403);
        // So may the app itself: an update that began meanwhile has its checkpoint by now, and the
        // grant just read may be the one that update takes back. Asked last, right before the dispatch,
        // and once more by the transport at the moment the action leaves: on a customer computer
        // the action waits its turn in the platform transport's queue, and an update can begin then.
        if (await isPublicationPending(options.homePath, app)) return context.json(pendingPublication, 409);
        signal.throwIfAborted();
        const result = await client.callAppAction(owner, {
          service: input.service, action: input.action, label: accounts[0].label,
          connectionId: accounts[0].connectionId, params, read: action.risk === "read",
        }, signal, async () => {
          if (await isPublicationPending(options.homePath, app)) throw new Error(PUBLICATION_PENDING);
        });
        return context.json({ ...result, service: input.service, action: input.action });
      }
    } catch (error: unknown) {
      // The only gate this route gives the transport is the publication check: the action was not sent.
      if (error instanceof BotIntegrationNotSentError) return context.json(pendingPublication, 409);
      console.warn("[app-capabilities] request failed", error instanceof Error ? error.name : "UnknownError");
      if (error instanceof BotBrokerActionError && error.code === "not_granted"
        || error instanceof RabbitError && ["forbidden", "not_found"].includes(error.code)) return context.json(failures.denied, 403);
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

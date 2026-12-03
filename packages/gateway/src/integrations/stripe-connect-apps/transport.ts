import { withinIntegrationDeadline } from "../bounded-proxy-transport.js";
import { FINANCE_WRITE_ACTIONS } from "../finance-writes.js";
import { GoogleWorkspaceOAuthError } from "../google-workspace/oauth.js";
import { discardGoogleWorkspaceBody, readGoogleWorkspaceJson } from "../google-workspace/provider-response.js";
import type { GoogleWorkspaceAction } from "../google-workspace/types.js";
import { validateActionParams } from "../parameter-validation.js";
import { EXPANSION_SERVICE_REGISTRY } from "../registry-expansion.js";
import { encodeStripeForm } from "./form.js";
import { STRIPE_CONNECT_ORIGIN, STRIPE_CONNECT_SCOPE, StripeConnectSubject } from "./oauth.js";

const actions = { ...EXPANSION_SERVICE_REGISTRY.stripe.actions, ...FINANCE_WRITE_ACTIONS.stripe };
const endpoints = {
  list_payouts: "/v1/payouts",
  list_refunds: "/v1/refunds",
  list_charges: "/v1/charges",
  list_balance_transactions: "/v1/balance_transactions",
  list_customers: "/v1/customers",
  get_customer: /^\/v1\/customers\/cus_[A-Za-z0-9]{1,124}$/,
  list_subscriptions: "/v1/subscriptions",
  list_invoices: "/v1/invoices",
  list_payment_intents: "/v1/payment_intents",
  get_balance: "/v1/balance",
  create_customer: "/v1/customers",
  update_customer: /^\/v1\/customers\/cus_[A-Za-z0-9]{1,124}$/,
} as const;
const responseCap = 1024 * 1024;

export class StripeConnectError extends Error {
  constructor(readonly status = 502, readonly headers?: Record<string, string>) {
    super("Integration unavailable");
  }
}

export function createStripeConnectAction(options: { clientId: string; live: boolean; fetcher?: typeof fetch }): GoogleWorkspaceAction {
  const { clientId, live, fetcher = fetch } = options;
  const mode = live ? ":live" : ":test";
  return async (credential, input) => {
    if (credential.clientId !== clientId || !StripeConnectSubject.safeParse(credential.subject).success
      || !credential.subject?.endsWith(mode) || !credential.scopes.includes(STRIPE_CONNECT_SCOPE)) {
      throw new GoogleWorkspaceOAuthError("consent_required");
    }
    if (!Object.hasOwn(endpoints, input.actionId)) throw new StripeConnectError();
    const endpoint = endpoints[input.actionId as keyof typeof endpoints];
    const action = actions[input.actionId];
    const api = action?.directApi;
    const params = input.params ?? {};
    if (!api || !validateActionParams(action, params).valid) throw new StripeConnectError();
    const isRead = action.risk === "read";
    if (api.method !== (isRead ? "GET" : "POST") || (!isRead && !api.mapBody)) throw new StripeConnectError();
    const url = new URL(typeof api.url === "function" ? api.url(params) : api.url);
    const expectedPath = typeof endpoint === "string" ? url.pathname === endpoint : endpoint.test(url.pathname);
    if (url.origin !== STRIPE_CONNECT_ORIGIN || !expectedPath || url.username || url.password || url.search || url.hash) {
      throw new StripeConnectError();
    }
    const query = api.mapParams?.(params);
    if (query) url.search = new URLSearchParams(query).toString();
    const body = api.mapBody ? encodeStripeForm(api.mapBody(params)) : undefined;
    const deadline = AbortSignal.timeout(10_000);
    const admission = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    await input.beforeSend?.();
    admission.throwIfAborted();
    const signal = isRead ? admission : deadline;
    const response = await withinIntegrationDeadline(() => fetcher(url.href, {
      method: api.method, redirect: "error", signal, body,
      // The existing REST contracts use the merchant account’s API version.
      headers: { Authorization: `Basic ${Buffer.from(`${credential.accessToken}:`).toString("base64")}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/x-www-form-urlencoded" }) },
    }), signal);
    if (!response.ok) {
      discardGoogleWorkspaceBody(response.body);
      if (response.status === 401) throw new GoogleWorkspaceOAuthError("invalid_grant");
      const retryAfter = response.headers.get("retry-after");
      throw new StripeConnectError(response.status, retryAfter ? { "retry-after": retryAfter } : undefined);
    }
    try {
      return { data: await readGoogleWorkspaceJson(response, responseCap, signal) };
    } catch (error: unknown) {
      if (isRead) throw error;
      console.warn("[stripe-connect] Completed write response unavailable", error instanceof Error ? error.name : "UnknownError");
      return { data: { status: "completed", resultWithheld: true } };
    }
  };
}

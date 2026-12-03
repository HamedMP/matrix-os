import { createHash } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod/v4";
import { INTERCOM_CONNECT_AUTHORIZE_PATH, ZENDESK_CONNECT_AUTHORIZE_PATH } from "@matrix-os/contracts";
import { DISCORD_ORIGIN } from "../discord-connect-apps/http.js";
import type { IntegrationBroadcast } from "../routes.js";
import { WORKSPACE_OAUTH_FAMILIES } from "./types.js";
import { intercomRegions, IntercomRegionSchema } from "../intercom-connect-apps/regions.js";
import { ZendeskTenant } from "../zendesk-connect-apps/tenant.js";
import { QuickBooksRealm } from "../quickbooks-connect-apps/identity.js";
import { WorkspaceState, type GoogleWorkspaceRuntime } from "./runtime.js";

const code = z.string().min(1).max(4096).regex(/^[^\s\x00-\x1f\x7f]+$/);
const providerError = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const cookie = (state: string) => `__Host-matrix-workspace-${createHash("sha256").update(state).digest("hex").slice(0, 32)}`;
const completionPage = "<!doctype html><meta charset=utf-8><title>Account connected</title>Return to Matrix to use your connection.";

function tenantPage(state: string, proof: string) {
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect Zendesk</title><main>
<h1>Connect Zendesk</h1>
<form method="post" action="${ZENDESK_CONNECT_AUTHORIZE_PATH}">
<input type="hidden" name="state" value="${state}">
<input type="hidden" name="proof" value="${proof}">
<p><label for="tenant">Zendesk subdomain</label></p>
<p id="tenant-hint">Enter the part before .zendesk.com in your account address.</p>
<p><input id="tenant" name="tenant" aria-describedby="tenant-hint" type="text" required maxlength="63"
 autocapitalize="none" spellcheck="false" autocomplete="off"></p>
<button type="submit">Continue to Zendesk</button>
</form>
</main></html>`;
}

function intercomRegionPage(state: string, proof: string) {
  const choices = Object.entries(intercomRegions).map(([region, { label }]) =>
    `<label><input type="radio" name="region" value="${region}" required> ${label}</label>`).join(" ");
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect Intercom</title><main>
<h1>Connect Intercom</h1>
<form method="post" action="${INTERCOM_CONNECT_AUTHORIZE_PATH}">
<input type="hidden" name="state" value="${state}">
<input type="hidden" name="proof" value="${proof}">
<fieldset><legend>Data region</legend>${choices}</fieldset>
<button type="submit">Continue to Intercom</button>
</form>
</main></html>`;
}

function prepareResponse(c: Context) {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
}

export function createGoogleWorkspaceOAuthRoutes(options: {
  runtime: GoogleWorkspaceRuntime;
  resolveUserId(c: Context): Promise<string | null>;
  broadcast?: IntegrationBroadcast;
}): Hono {
  const app = new Hono();
  for (const family of ["zendesk", "intercom"] as const) {
    app.post(`/${family}/oauth/authorize`, bodyLimit({ maxSize: 1024 }), async c => {
      prepareResponse(c);
      const owner = await options.resolveUserId(c);
      if (!owner) return c.json({ error: "Unauthorized" }, 401);
      if (new URL(c.req.url).search || c.req.header("content-type")?.split(";", 1)[0]?.trim() !== "application/x-www-form-urlencoded") {
        return c.json({ error: "Connection unavailable" }, 400);
      }
      const form = new URLSearchParams(await c.req.text());
      const state = WorkspaceState.safeParse(form.get("state"));
      const selection = family === "zendesk" ? ZendeskTenant.safeParse(form.get("tenant")) : IntercomRegionSchema.safeParse(form.get("region"));
      const proof = form.get("proof");
      if (form.size !== 3 || !state.success || !selection.success || !proof || !/^[0-9a-f]{64}$/.test(proof)) {
        return c.json({ error: family === "zendesk" ? "Enter a valid Zendesk subdomain." : "Choose a valid Intercom data region." }, 400);
      }
      try {
        const result = await options.runtime.authorize(owner, state.data, family, { selection: selection.data, proof });
        setCookie(c, cookie(state.data), result.proof, { httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: 600 });
        return c.redirect(result.url, 303);
      } catch (error: unknown) {
        console.warn("[integration-oauth] Consent selection failed", error instanceof Error ? error.name : "UnknownError");
        return c.json({ error: "Connection unavailable. Start again from Matrix." }, 403);
      }
    });
  }
  for (const family of WORKSPACE_OAUTH_FAMILIES) {
    app.get(`/${family}/oauth/authorize`, async c => {
      prepareResponse(c);
      const owner = await options.resolveUserId(c);
      if (!owner) return c.json({ error: "Unauthorized" }, 401);
      const query = new URL(c.req.url).searchParams;
      const state = WorkspaceState.safeParse(query.get("state"));
      if (!state.success || query.size !== 1) return c.json({ error: "Connection unavailable" }, 400);
      try {
        if (family === "zendesk" || family === "intercom") {
          const proof = await options.runtime.selectionForm(owner, state.data, family);
          const formOrigins = family === "zendesk" ? "https://*.zendesk.com"
            : Object.values(intercomRegions).map(region => region.consentOrigin).join(" ");
          c.header("Content-Security-Policy", `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' ${formOrigins}`);
          return c.html(family === "zendesk" ? tenantPage(state.data, proof) : intercomRegionPage(state.data, proof));
        }
        const { url, proof } = await options.runtime.authorize(owner, state.data, family);
        setCookie(c, cookie(state.data), proof, { httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: 600 });
        return c.redirect(url);
      } catch (error: unknown) {
        console.warn("[integration-oauth] Browser consent failed", error instanceof Error ? error.name : "UnknownError");
        return c.json({ error: "Connection unavailable. Start again from Matrix." }, 403);
      }
    });
    app.get(`/${family}/oauth/callback`, async c => {
      prepareResponse(c);
      const query = new URL(c.req.url).searchParams;
      const state = WorkspaceState.safeParse(query.get("state"));
      const authCode = code.safeParse(query.get("code"));
      const denied = providerError.safeParse(query.get("error"));
      const errorDescription = query.get("error_description");
      const selectionQuerySize = denied.success && errorDescription !== null && errorDescription.length <= 512 ? 3 : 2;
      const realm = family === "quickbooks" && authCode.success ? QuickBooksRealm.safeParse(query.get("realmId")) : undefined;
      if (((family === "zendesk" || family === "intercom") && query.size !== selectionQuerySize)
        || (family === "quickbooks" && (authCode.success
          ? query.size !== 3 || !realm?.success || authCode.data.length > 512
          : query.has("realmId") || query.size !== selectionQuerySize))
        || (family === "discord" && (query.get("iss") !== DISCORD_ORIGIN || query.getAll("iss").length !== 1))
        || !state.success || query.has("code") === query.has("error") || authCode.success === denied.success
        || ["code", "state", "error"].some(key => query.getAll(key).length > 1)) {
        return c.json({ error: "Connection unavailable" }, 400);
      }
      const cookieName = cookie(state.data);
      const proof = getCookie(c, cookieName);
      if (!proof || !/^[0-9a-f]{64}$/.test(proof)) return c.json({ error: "Connection unavailable" }, 403);
      deleteCookie(c, cookieName, { path: "/", secure: true });
      try {
        const result = await options.runtime.complete(state.data, proof, authCode.data, c.req.raw.signal, family, realm?.data);
        if (!result) return c.json({ error: "Connection was not completed" }, 400);
        try {
          options.broadcast?.({ type: "integration:connected", service: result.connection.service, accountLabel: result.connection.account_label });
        } catch (error: unknown) {
          console.warn("[integration-oauth] Connection notification failed", error instanceof Error ? error.name : "UnknownError");
        }
        return result.redirectUri ? c.redirect(result.redirectUri) : c.html(completionPage);
      } catch (error: unknown) {
        console.warn("[integration-oauth] OAuth callback failed", error instanceof Error ? error.name : "UnknownError");
        return c.json({ error: "Connection unavailable. Start again from Matrix." }, 502);
      }
    });
  }
  return app;
}

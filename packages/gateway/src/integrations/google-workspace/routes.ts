import { createHash } from "node:crypto";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod/v4";
import { DISCORD_ORIGIN } from "../discord-connect-apps/http.js";
import type { IntegrationBroadcast } from "../routes.js";
import { WORKSPACE_OAUTH_FAMILIES } from "./types.js";
import { WorkspaceState, type GoogleWorkspaceRuntime } from "./runtime.js";

const code = z.string().min(1).max(4096).regex(/^[^\s\x00-\x1f\x7f]+$/);
const providerError = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const cookie = (state: string) => `__Host-matrix-workspace-${createHash("sha256").update(state).digest("hex").slice(0, 32)}`;
const completionPage = "<!doctype html><meta charset=utf-8><title>Account connected</title>Return to Matrix to use your connection.";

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
  for (const family of WORKSPACE_OAUTH_FAMILIES) {
    app.get(`/${family}/oauth/authorize`, async c => {
      prepareResponse(c);
      const owner = await options.resolveUserId(c);
      if (!owner) return c.json({ error: "Unauthorized" }, 401);
      const query = new URL(c.req.url).searchParams;
      const state = WorkspaceState.safeParse(query.get("state"));
      if (!state.success || query.size !== 1) return c.json({ error: "Connection unavailable" }, 400);
      try {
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
      if ((family === "discord" && (query.get("iss") !== DISCORD_ORIGIN || query.getAll("iss").length !== 1))
        || !state.success || query.has("code") === query.has("error") || authCode.success === denied.success
        || ["code", "state", "error"].some(key => query.getAll(key).length > 1)) {
        return c.json({ error: "Connection unavailable" }, 400);
      }
      const cookieName = cookie(state.data);
      const proof = getCookie(c, cookieName);
      if (!proof || !/^[0-9a-f]{64}$/.test(proof)) return c.json({ error: "Connection unavailable" }, 403);
      deleteCookie(c, cookieName, { path: "/", secure: true });
      try {
        const result = await options.runtime.complete(state.data, proof, authCode.data, c.req.raw.signal, family);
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

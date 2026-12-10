import { join } from "node:path";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getOptionalRequestPrincipal, hasVerifiedRuntimeBearer } from "../request-principal.js";
import { appDocumentIsolation, isNativeClientRequest, isPageInitiatedRequest } from "../security/document-isolation.js";
import { registerBrowserLabRoutes, type BrowserLabHandle, type BrowserLabOptions } from "../browser-lab/routes.js";
import {
  createAppDispatcher,
  appSessionMiddleware,
  resolveAppBySlug,
  loadManifest,
  computeRuntimeState,
  deriveAppSessionKey,
  signAppSession,
  buildSetCookie,
  AckStore,
  MobileAppSessionTokenStore,
  SAFE_SLUG,
  ProcessManager,
  PortPool,
  APP_PORT_RANGE,
} from "../app-runtime/index.js";
import { storeQuarantineGuard } from "../store/kill-list.js";
import { appDistributionStatus } from "../store/runtime-trust.js";
import { isPublicationPending, PUBLICATION_PENDING, storePublicationGuard } from "../store/publication-settlement.js";

const APP_SESSION_BODY_LIMIT_BYTES = 4096;
const HANDLE_PATTERN = /^[a-z][a-z0-9-]{2,30}$/;

export interface AppRuntimeRouteDeps {
  homePath: string;
  appSessionMasterSecret: string;
  devAppAuthBypass: boolean;
  browserLab?: Omit<BrowserLabOptions, "deriveKey"> & { onRegistered?: (lab: BrowserLabHandle) => void };
  publicHost: string;
  onAppError: (event: { errorKind: string; appSlug?: string }) => void;
}

export function registerAppRuntimeRoutes(app: Hono, deps: AppRuntimeRouteDeps): ProcessManager {
  const {
    homePath,
    appSessionMasterSecret,
    devAppAuthBypass,
    publicHost,
    onAppError,
  } = deps;
  const ackStore = new AckStore();
  const mobileSessionTokens = new MobileAppSessionTokenStore({
    ttlMs: 60_000,
    maxEntries: 256,
  });
  const appSessionBodyLimit = bodyLimit({ maxSize: APP_SESSION_BODY_LIMIT_BYTES });

  // Browser and Cloud desktop are OS surfaces, not installed owner apps. Only
  // the enabled, owner-bound shared runtime may admit them without a manifest.
  const browserOwnerId = deps.browserLab?.setupOwnerId ?? (deps.browserLab?.enabled ? deps.browserLab.sharedBrowser?.ownerId : undefined);
  const isOsBrowser = (slug: string) => slug === "browser-lab" && Boolean(browserOwnerId);
  async function authorizeOsBrowser(c: Context): Promise<Response | null> {
    // Configured identity alone (including insecure dev mode) is not proof.
    if (!hasVerifiedRuntimeBearer(c)) return c.json({ error: "Unauthorized" }, 401);
    const principal = getOptionalRequestPrincipal(c, {
      configuredUserId: browserOwnerId, isTrustedSingleUserGateway: true,
    });
    if (!principal) return c.json({ error: "Unauthorized" }, 401);
    if (principal.userId !== browserOwnerId) return c.json({ error: "Forbidden" }, 403);
    // Consume even an ignored body so bodyLimit enforces chunked requests before
    // issuing a credential, not only requests with a Content-Length header.
    await c.req.text();
    return null;
  }

  app.get("/api/apps/:slug/manifest", async (c) => {
    const slug = c.req.param("slug");
    if (!SAFE_SLUG.test(slug)) {
      return c.json({ error: "invalid slug" }, 400);
    }
    const appsDir = join(homePath, "apps");
    const result = await loadManifest(appsDir, slug);
    if (!result.ok) {
      if (result.error.code === "not_found") return c.json({ error: "not found" }, 404);
      return c.json({ error: "internal" }, 500);
    }
    const resolved = await resolveAppBySlug(appsDir, slug);
    if (!resolved.ok) return c.json({ error: "internal" }, 500);
    const appDir = resolved.entry.appDir;
    const runtimeState = await computeRuntimeState(result.manifest, appDir);
    const distributionStatus = await appDistributionStatus(homePath, slug, result.manifest.listingTrust);
    // Present only while the app's Store install or update is not settled: a session is refused then.
    const publicationPending = await isPublicationPending(homePath, slug);
    return c.json({ manifest: result.manifest, runtimeState, distributionStatus, ...(publicationPending ? { publicationPending: true } : {}) });
  });

  app.post("/api/apps/:slug/ack", appSessionBodyLimit, async (c) => {
    const slug = c.req.param("slug");
    if (!SAFE_SLUG.test(slug)) {
      return c.json({ error: "invalid slug" }, 400);
    }
    const appsDir = join(homePath, "apps");
    const result = await loadManifest(appsDir, slug);
    if (!result.ok) {
      if (result.error.code === "not_found") return c.json({ error: "not found" }, 404);
      return c.json({ error: "internal" }, 500);
    }
    const manifest = result.manifest;
    if (manifest.scope !== "personal") {
      return c.json({ error: "scope_mismatch" }, 409);
    }
    const distributionStatus = await appDistributionStatus(homePath, slug, manifest.listingTrust);
    if (distributionStatus === "blocked") {
      return c.json({ error: "install_blocked_by_policy" }, 403);
    }
    if (distributionStatus === "installable") {
      return c.json({ error: "ack_not_applicable" }, 400);
    }
    const { ack, expiresAt } = ackStore.mint(slug, "gateway-owner");
    return c.json({ ack, expiresAt });
  });

  app.post("/api/apps/:slug/session", appSessionBodyLimit, async (c) => {
    const slug = c.req.param("slug");
    if (!SAFE_SLUG.test(slug)) {
      return c.json({ error: "invalid slug" }, 400);
    }
    if (isOsBrowser(slug)) {
      const denied = await authorizeOsBrowser(c);
      if (denied) return denied;
    } else {
      const appsDir = join(homePath, "apps");
      const result = await loadManifest(appsDir, slug);
      // A Store install or update that is not settled may still be taken back: it does not open.
      // Asked once the manifest lookup has answered and before that answer is used: an update
      // has the previous app in Trash before the new one is published, so a lookup that found
      // nothing (or the new release) while a checkpoint is there met an app that is being
      // updated, not a missing one. Asked earlier, an update that began during the lookup was 404.
      if (await isPublicationPending(homePath, slug)) {
        return c.json({ error: PUBLICATION_PENDING }, 409);
      }
      if (!result.ok) {
        if (result.error.code === "not_found") return c.json({ error: "not found" }, 404);
        return c.json({ error: "internal" }, 500);
      }
      const manifest = result.manifest;
      if (manifest.scope !== "personal") {
        return c.json({ error: "scope_mismatch" }, 409);
      }
      // A verified Store install opens under the community tier (see appDistributionStatus).
      const distributionStatus = await appDistributionStatus(homePath, slug, manifest.listingTrust);
      if (distributionStatus === "blocked") {
        return c.json({ error: "install_blocked_by_policy" }, 403);
      }
      if (distributionStatus === "gated") {
        let body: { ack?: string } = {};
        try {
          body = await c.req.json();
        } catch (err) {
          if (!(err instanceof SyntaxError) && (err as { name?: string }).name !== "BodyLimitError") {
            throw err;
          }
        }
        if (!body.ack || !ackStore.peekAck(slug, "gateway-owner", body.ack)) {
          return c.json({ error: "install_gated" }, 409);
        }
      }
    }
    const key = deriveAppSessionKey(appSessionMasterSecret, slug);
    const nowSec = Math.floor(Date.now() / 1000);
    const maxAge = 600;
    const payload = {
      v: 1 as const,
      slug,
      principal: "gateway-owner" as const,
      scope: "personal" as const,
      iat: nowSec,
      exp: nowSec + maxAge,
    };
    const token = signAppSession(key, payload);
    const cookie = buildSetCookie(slug, token, {
      maxAge,
      secure: c.req.url.startsWith("https"),
    });
    return c.json({ expiresAt: payload.exp * 1000 }, 200, {
      "Set-Cookie": cookie,
    });
  });

  app.post("/api/apps/:slug/session-token", appSessionBodyLimit, async (c) => {
    const slug = c.req.param("slug");
    if (!SAFE_SLUG.test(slug)) {
      return c.json({ error: "invalid slug" }, 400);
    }
    if (isOsBrowser(slug)) {
      const denied = await authorizeOsBrowser(c);
      if (denied) return denied;
    } else {
      const appsDir = join(homePath, "apps");
      const result = await loadManifest(appsDir, slug);
      // The same settlement gate as a browser session, asked at the same point for the same
      // reason: a native launch opens nothing either.
      if (await isPublicationPending(homePath, slug)) {
        return c.json({ error: PUBLICATION_PENDING }, 409);
      }
      if (!result.ok) {
        if (result.error.code === "not_found") return c.json({ error: "not found" }, 404);
        return c.json({ error: "internal" }, 500);
      }
      const manifest = result.manifest;
      if (manifest.scope !== "personal") {
        return c.json({ error: "scope_mismatch" }, 409);
      }
      // A verified Store install opens under the community tier (see appDistributionStatus).
      const distributionStatus = await appDistributionStatus(homePath, slug, manifest.listingTrust);
      if (distributionStatus === "blocked") {
        return c.json({ error: "install_blocked_by_policy" }, 403);
      }
      if (distributionStatus === "gated") {
        let body: { ack?: string } = {};
        try {
          body = await c.req.json();
        } catch (err) {
          if (!(err instanceof SyntaxError) && (err as { name?: string }).name !== "BodyLimitError") {
            throw err;
          }
        }
        if (!body.ack || !ackStore.peekAck(slug, "gateway-owner", body.ack)) {
          return c.json({ error: "install_gated" }, 409);
        }
      }
    }
    const routingHandle = process.env.MATRIX_HANDLE;
    const { token, expiresAt } = mobileSessionTokens.mint(slug, Date.now(), {
      routingKey: routingHandle && HANDLE_PATTERN.test(routingHandle) ? routingHandle : undefined,
      native: isNativeClientRequest(c),
    });
    return c.json({
      token,
      expiresAt,
      launchUrl: `/apps/${slug}/?session=${encodeURIComponent(token)}`,
    });
  });

  app.use("/apps/:slug/*", async (c, next) => {
    const slug = c.req.param("slug");
    if (!slug || !SAFE_SLUG.test(slug)) {
      return c.json({ error: "invalid slug" }, 400);
    }
    const url = new URL(c.req.url);
    const token = url.searchParams.get("session");
    if (!token) {
      await next();
      return;
    }
    const launch = mobileSessionTokens.consume(slug, token);
    if (!launch) {
      return c.html("<!doctype html><title>Session expired</title><p>Session expired.</p>", 401, {
        "Cache-Control": "no-store",
        "Content-Type": "text/html; charset=utf-8",
      });
    }

    const key = deriveAppSessionKey(appSessionMasterSecret, slug);
    const nowSec = Math.floor(Date.now() / 1000);
    const maxAge = 600;
    const payload = {
      v: 1 as const,
      slug,
      principal: "gateway-owner" as const,
      scope: "personal" as const,
      iat: nowSec,
      exp: nowSec + maxAge,
      // A native client opens the URL itself; a link or frame in a page does not count.
      ...(launch.native && !isPageInitiatedRequest(c) ? { native: true as const } : {}),
    };
    const cookie = buildSetCookie(slug, signAppSession(key, payload), {
      maxAge,
      secure: c.req.url.startsWith("https"),
    });
    url.searchParams.delete("session");
    const nextSearch = url.searchParams.toString();
    const location = `${url.pathname}${nextSearch ? `?${nextSearch}` : ""}${url.hash}`;
    return new Response(null, {
      status: 302,
      headers: {
        "Cache-Control": "no-store",
        "Location": location,
        "Set-Cookie": cookie,
      },
    });
  });

  const browserLab = registerBrowserLabRoutes(app, {
    enabled: deps.browserLab?.enabled ?? false,
    productUiPath: deps.browserLab?.productUiPath,
    computerId: deps.browserLab?.computerId,
    setupOwnerId: deps.browserLab?.setupOwnerId,
    deriveKey: (slug) => deriveAppSessionKey(appSessionMasterSecret, slug),
    isAllowedOrigin: deps.browserLab?.isAllowedOrigin ?? (() => false),
    upgradeWebSocket: deps.browserLab?.upgradeWebSocket,
    viewerAuthorization: deps.browserLab?.viewerAuthorization,
    sharedBrowser: deps.browserLab?.sharedBrowser,
  });
  deps.browserLab?.onRegistered?.(browserLab);

  // Matrix Store kill list (spec 2786): a quarantined app's documents are refused, its data kept.
  app.use("/apps/:slug/*", storeQuarantineGuard(homePath));
  // A release that is not settled (its checkpoint is still there) serves nothing until it is.
  app.use("/apps/:slug/*", storePublicationGuard(homePath));
  // Below this point every /apps/ response is app content, not an OS surface.
  app.use("/apps/:slug/*", appDocumentIsolation((slug) => deriveAppSessionKey(appSessionMasterSecret, slug)));

  if (!devAppAuthBypass) {
    app.use(
      "/apps/:slug/*",
      appSessionMiddleware((slug) =>
        deriveAppSessionKey(appSessionMasterSecret, slug),
      ),
    );
  }

  const portPool = new PortPool({ ...APP_PORT_RANGE, cap: 100 });
  const processManager = new ProcessManager({
    homeDir: homePath,
    portPool,
    maxProcesses: 10,
    reaperIntervalMs: 30_000,
  });

  app.route("/apps/:slug", createAppDispatcher(homePath, {
    processManager,
    publicHost,
    onAppError,
  }));

  return processManager;
}

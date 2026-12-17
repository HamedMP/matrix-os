// GET/PATCH /api/terminal/appearance (spec 2772 B1, T1–T5). Owner-only,
// studio_v2_terminals gated, generic errors only.
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  PatchTerminalAppearanceRequestSchema,
  TerminalAppearanceDocumentSchema,
} from "@matrix-os/contracts/terminal-appearance";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { createRateLimiter, type RateLimiter } from "../security/rate-limiter.js";
import { terminalRuntimeOwnerAccess } from "../shell/workspace-routes.js";
import { studioV2TerminalsEnabled } from "../terminal/studio-v2-flag.js";
import { TerminalAppearanceConflictError, type LegacyAppearanceImport, type LegacyTerminalAppearance, type TerminalAppearanceRepository } from "./repository.js";

const PATCH_BODY_LIMIT = 16 * 1024;
const LEGACY_THEME_IDS: Record<string, string> = { dark: "matrix-night", light: "matrix-light", matrix: "matrix-classic" };

/** Reads `system/shell-preferences/terminal-global.json` only when the owner has one. */
export function legacyTerminalAppearance(homePath: string, load: () => Promise<{
  shellThemeId?: string; fontFamily?: string; ligatures?: boolean; cursorStyle?: "block" | "bar" | "underline";
}>): LegacyTerminalAppearance {
  return async () => {
    try {
      const info = await lstat(join(homePath, "system", "shell-preferences", "terminal-global.json"));
      if (!info.isFile()) return null;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const legacy = await load();
    const imported: LegacyAppearanceImport = {};
    if (legacy.fontFamily || legacy.ligatures !== undefined) {
      imported.font = {
        ...(legacy.fontFamily ? { family: legacy.fontFamily } : {}),
        ...(legacy.ligatures !== undefined ? { ligatures: legacy.ligatures } : {}),
      };
    }
    if (legacy.cursorStyle) imported.cursor = { style: legacy.cursorStyle };
    const themeId = legacy.shellThemeId ? LEGACY_THEME_IDS[legacy.shellThemeId] ?? legacy.shellThemeId : undefined;
    // dark and light were the follow-the-app pair; anything else was a chosen look, kept as pinned.
    if (themeId && themeId !== "matrix-night" && themeId !== "matrix-light" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(themeId)) {
      imported.themeSource = "pinned";
      imported.pinnedThemeId = themeId;
    }
    return imported;
  };
}

export interface TerminalAppearanceRouteDeps {
  repository: TerminalAppearanceRepository | null;
  legacy?: LegacyTerminalAppearance;
  getPrincipal(context: Context): RequestPrincipal;
  terminalOwnerIds: readonly string[];
  enabled?: () => boolean | Promise<boolean>;
  rateLimiter?: RateLimiter;
  /**
   * Tells the owner's connected clients that a write landed, so they refetch
   * (spec T3). Required so production wiring cannot leave it out.
   */
  notifyOwner(ownerId: string, event: TerminalAppearanceChangedEvent): void;
}

/** Generic change event: the new revision and timestamp only, never the document. */
export interface TerminalAppearanceChangedEvent {
  type: "terminal-appearance:changed";
  revision: number;
  updatedAt: string;
}

export function createTerminalAppearanceRoutes(deps: TerminalAppearanceRouteDeps): Hono {
  const app = new Hono();
  const enabled = deps.enabled ?? (() => studioV2TerminalsEnabled());
  const limiter = deps.rateLimiter ?? createRateLimiter({ maxAttempts: 60, windowMs: 60_000, lockoutMs: 0, maxKeys: 1_000 });
  const patchLimit = bodyLimit({ maxSize: PATCH_BODY_LIMIT, onError: (c) => c.json({ error: "invalid_request" }, 413) });

  function owner(c: Context): RequestPrincipal | Response {
    let principal: RequestPrincipal;
    try {
      principal = deps.getPrincipal(c);
    } catch (error: unknown) {
      if (!isRequestPrincipalError(error)) throw error;
      const mapped = mapRequestPrincipalError(error);
      if (mapped.log) console.error("[terminal-appearance] principal misconfigured:", error.name);
      return c.json(mapped.body, mapped.status);
    }
    const access = terminalRuntimeOwnerAccess(principal, deps.terminalOwnerIds);
    if (access === "unavailable") return c.json({ error: "misconfigured" }, 503);
    if (access !== "allowed") return c.json({ error: "forbidden" }, 403);
    return principal;
  }

  app.get("/", async (c) => {
    if (!(await enabled())) return c.json({ error: "unavailable" }, 503);
    const principal = owner(c);
    if (principal instanceof Response) return principal;
    if (!deps.repository) return c.json({ error: "misconfigured" }, 503);
    if (!limiter.check(principal.userId)) return c.json({ error: "rate_limited" }, 429);
    try {
      return c.json(TerminalAppearanceDocumentSchema.parse(await deps.repository.get(principal.userId, deps.legacy)));
    } catch (error: unknown) {
      console.error("[terminal-appearance] read failed:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "runtime_unavailable" }, 503);
    }
  });

  app.patch("/", patchLimit, async (c) => {
    if (!(await enabled())) return c.json({ error: "unavailable" }, 503);
    const principal = owner(c);
    if (principal instanceof Response) return principal;
    if (!deps.repository) return c.json({ error: "misconfigured" }, 503);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return c.json({ error: "invalid_request" }, 400);
      throw error;
    }
    const request = PatchTerminalAppearanceRequestSchema.safeParse(body);
    if (!request.success) return c.json({ error: "invalid_request" }, 400);
    try {
      // The row exists after a GET; a PATCH first creates it with the defaults.
      await deps.repository.get(principal.userId, deps.legacy);
      const document = await deps.repository.patch(principal.userId, request.data);
      try {
        deps.notifyOwner(principal.userId, {
          type: "terminal-appearance:changed", revision: document.revision, updatedAt: document.updatedAt,
        });
      } catch (error: unknown) {
        console.warn("[terminal-appearance] change notification failed:", error instanceof Error ? error.name : "UnknownError");
      }
      return c.json(TerminalAppearanceDocumentSchema.parse(document));
    } catch (error: unknown) {
      if (error instanceof TerminalAppearanceConflictError) {
        return c.json({ error: "terminal_appearance_conflict", latestRevision: error.latestRevision }, 409);
      }
      console.error("[terminal-appearance] write failed:", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "runtime_unavailable" }, 503);
    }
  });

  return app;
}

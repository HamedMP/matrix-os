import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  HostedHerdrAdmitSchema, HostedHerdrIdentitySchema, TerminalRuntimeError,
  type HostedHerdrAuthority, type HostedHerdrRow, type TerminalRuntimeSocketClient,
} from "@matrix-os/terminal-runtime";
import { HostedHerdrWorkspaceSchema, type HostedHerdrWorkspace } from "@matrix-os/contracts";
import { readPreviewTerminalOwner } from "../auth.js";
import { studioOwnerTargetError, type RuntimeIdentity } from "../chat/expected-target.js";
import { isInteractiveOwnerPrincipal, type RequestPrincipal } from "../request-principal.js";
import type { TerminalTabFacts } from "../terminal-agent/events.js";

export interface HostedHerdrGateway {
  authority: HostedHerdrAuthority;
  runtimeIdentity: RuntimeIdentity;
  runtime: TerminalRuntimeSocketClient;
}

export function isHostedHerdrOwner(c: Context, principal: RequestPrincipal, gateway: HostedHerdrGateway): boolean {
  return !readPreviewTerminalOwner(c) && principal.userId === gateway.authority.ownerId
    && isInteractiveOwnerPrincipal(c, principal);
}

export function adoptedHerdrWorkspaces(rows: HostedHerdrRow[]): HostedHerdrWorkspace[] {
  const workspaces = new Map<string, HostedHerdrWorkspace>();
  for (const row of rows) {
    const { workspaceId, tabId } = row.ref;
    let workspace = workspaces.get(workspaceId);
    if (!workspace) {
      workspace = {
        scope: "herdr", id: workspaceId, herdrSession: row.session, herdrSpace: row.space,
        canonicalSize: { cols: 120, rows: 36 }, status: "running", revision: 0,
        createdAt: row.admittedAt, updatedAt: row.admittedAt, tabs: [],
      };
      workspaces.set(workspaceId, workspace);
    }
    workspace.tabs.push({
      id: tabId, workspaceId, incarnation: row.incarnation,
      name: row.tab.name ?? row.address, cwd: "", status: "running", accessScope: "owner",
      revision: 0, order: workspace.tabs.length, createdAt: row.admittedAt, updatedAt: row.admittedAt,
      herdrTab: row.tab,
    });
  }
  return [...workspaces.values()].map((workspace) => HostedHerdrWorkspaceSchema.parse(workspace));
}

export function adoptedHerdrTabFacts(row: HostedHerdrRow): TerminalTabFacts {
  return {
    ref: row.ref, name: row.tab.name ?? row.address, cwd: "", state: "live",
    ...(row.agentStatus ? { agentStatus: row.agentStatus } : {}),
    sidebar: {
      incarnation: row.incarnation,
      paneId: row.address,
      workspaceTab: {
        workspaceId: row.space.id, tabId: row.tab.id,
        ...(row.space.name ? { workspaceName: row.space.name } : {}),
        ...(row.tab.name ? { tabName: row.tab.name } : {}),
      },
      ...(row.foreground ? { foreground: row.foreground } : {}),
      ...(row.agentSessionTitle ? { agentSessionTitle: row.agentSessionTitle } : {}),
    },
  };
}

export function registerHostedHerdrAdoptionRoutes(
  app: Hono, gateway: HostedHerdrGateway, getPrincipal: (c: Context) => RequestPrincipal,
): void {
  const gate = (c: Context) => {
    const principal = getPrincipal(c);
    if (!isHostedHerdrOwner(c, principal, gateway)) return c.json({ error: "Terminal operation failed" }, 404);
    const reason = studioOwnerTargetError(c, principal, gateway.authority.ownerId, gateway.runtimeIdentity);
    if (!reason) return null;
    return c.json({ error: "Terminal operation unavailable" },
      reason === "invalid_request" ? 400 : reason === "conflict" ? 409 : reason === "forbidden" ? 403 : 503);
  };

  app.get("/herdr-import", async (c, next) => {
    if (c.req.query("binding") !== "adopt-v1") return next();
    const principal = getPrincipal(c);
    if (!isHostedHerdrOwner(c, principal, gateway)) return c.json({ error: "Terminal operation failed" }, 404);
    try {
      return c.json({ candidates: await gateway.runtime.discoverAdoptableHerdr(gateway.authority) });
    } catch (error: unknown) {
      console.warn("[gateway] Herdr candidate discovery unavailable", error instanceof Error ? error.name : "unknown_error");
      return c.json({ error: "Terminal operation unavailable" }, 503);
    }
  });

  app.post("/herdr-import/adopt", bodyLimit({ maxSize: 1_024 }), async (c) => {
    const refusal = gate(c);
    if (refusal) return refusal;
    try {
      const parsed = HostedHerdrAdmitSchema.parse(await c.req.json());
      return c.json(await gateway.runtime.adoptHerdrPane(gateway.authority, parsed), 201);
    } catch (error: unknown) {
      if (error instanceof SyntaxError || error instanceof Error && error.name === "ZodError") {
        return c.json({ error: "Invalid request" }, 400);
      }
      if (error instanceof TerminalRuntimeError && error.code === "not_found") return c.json({ error: "Terminal operation failed" }, 404);
      console.warn("[gateway] Herdr adoption unavailable", error instanceof Error ? error.name : "unknown_error");
      return c.json({ error: "Terminal operation unavailable" }, 503);
    }
  });

  app.post("/herdr-import/unadopt", bodyLimit({ maxSize: 1_024 }), async (c) => {
    const refusal = gate(c);
    if (refusal) return refusal;
    try {
      const parsed = HostedHerdrIdentitySchema.parse(await c.req.json());
      await gateway.runtime.releaseHerdrPane(gateway.authority, parsed);
      return c.body(null, 204);
    } catch (error: unknown) {
      if (error instanceof SyntaxError || error instanceof Error && error.name === "ZodError") {
        return c.json({ error: "Invalid request" }, 400);
      }
      if (error instanceof TerminalRuntimeError && error.code === "not_found") return c.json({ error: "Terminal operation failed" }, 404);
      console.warn("[gateway] Herdr release unavailable", error instanceof Error ? error.name : "unknown_error");
      return c.json({ error: "Terminal operation unavailable" }, 503);
    }
  });
}

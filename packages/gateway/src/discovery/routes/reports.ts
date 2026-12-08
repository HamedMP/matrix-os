import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod/v4";
import { ProgrammeIdSchema } from "@matrix-os/contracts/discovery";
import { DiscoveryError } from "../errors.js";
import { requireAdmin, type DiscoveryPrincipalResolver } from "../principal.js";
import type { ProgrammeService } from "../programme-service.js";
import type { ReportService } from "../report-service.js";

const VersionSchema = z.coerce.number().int().min(1).max(10_000);

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new DiscoveryError("invalid_request");
  return result.data;
}

/**
 * R32 reports. Reading (and the share link) is for members of the organisation only:
 * a public-link participant principal is refused (403). Creating a version is admin-only.
 */
export function registerReportRoutes(app: Hono, deps: { reports: ReportService; programmes: ProgrammeService; resolveActor: DiscoveryPrincipalResolver; jsonLimit: MiddlewareHandler }): void {
  const member = (c: Context) => {
    const actor = deps.resolveActor(c);
    if (actor.actorId.startsWith("participant:")) throw new DiscoveryError("forbidden");
    return actor;
  };
  const programme = async (c: Context) => {
    const pid = parse(ProgrammeIdSchema, c.req.param("pid"));
    await deps.programmes.getRow(pid);
    return pid;
  };

  app.get("/programmes/:pid/reports", async (c) => {
    member(c);
    return c.json({ items: await deps.reports.list(await programme(c)) });
  });
  app.post("/programmes/:pid/reports", deps.jsonLimit, async (c) => {
    const actor = member(c);
    requireAdmin(actor);
    return c.json(await deps.reports.create(await programme(c), actor.actorId), 201);
  });
  app.get("/programmes/:pid/reports/:v", async (c) => {
    member(c);
    return c.json(await deps.reports.get(await programme(c), parse(VersionSchema, c.req.param("v"))));
  });
  app.get("/programmes/:pid/reports/:v/compare", async (c) => {
    member(c);
    return c.json(await deps.reports.compare(await programme(c), parse(VersionSchema, c.req.param("v"))));
  });
  app.get("/programmes/:pid/reports/:v/pdf", async (c) => {
    member(c);
    const { bytes, filename } = await deps.reports.pdf(await programme(c), parse(VersionSchema, c.req.param("v")));
    return new Response(new Uint8Array(bytes), {
      headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${filename}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
    });
  });
}

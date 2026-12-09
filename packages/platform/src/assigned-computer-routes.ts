import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { workComputerTarget } from "@matrix-os/contracts/work-computer-host";
import { WorkComputerRequestSchema, type DesktopMove, type WorkComputerProvisioner } from "@matrix-os/contracts/work-computers";

export function createAssignedComputerRoutes(deps: {
  authenticate(input: { handle: string; token: string }): Promise<string | null>;
  currentMember(ownerId: string, organizationId: string): Promise<boolean>;
  provisioner?: WorkComputerProvisioner;
  move?(input: DesktopMove): Promise<void>;
}) {
  const app = new Hono();
  app.post("/internal/assigned-computers", bodyLimit({ maxSize: 8192 }), async c => {
    c.header("Cache-Control", "private, no-store");
    const handle = c.req.header("x-matrix-handle") ?? "";
    const token = c.req.header("authorization")?.match(/^Bearer ([A-Za-z0-9._~-]{32,4096})$/)?.[1];
    if (!token || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(handle)) return c.json({ error: "Unauthorized" }, 401);
    try {
      const ownerId = await deps.authenticate({ handle, token });
      if (!ownerId) return c.json({ error: "Unauthorized" }, 401);
      const parsed = WorkComputerRequestSchema.safeParse(await c.req.json());
      if (!parsed.success) return c.json({ error: "Invalid request" }, 400);
      const req = parsed.data;
      const subject = req.action === "move" ? req.input : req.target;
      if (subject.ownerId !== ownerId || (subject.organizationId && !await deps.currentMember(ownerId, subject.organizationId))) {
        return c.json({ error: "Forbidden" }, 403);
      }
      if (req.action === "move") {
        if (!deps.move) return c.json({ error: "Desktop unavailable" }, 503);
        await deps.move(req.input);
        return c.json({ moved: true });
      }
      if (!deps.provisioner) return c.json({ error: "Funding unavailable" }, 503);
      const target = req.target;
      if ((target.kind === "employee") !== Boolean(target.organizationId)
        || target.runtimeSlot !== workComputerTarget(target.kind, ownerId, target.id, target.organizationId).runtimeSlot) {
        return c.json({ error: "Invalid assignment" }, 400);
      }
      if (req.action === "status") {
        if (!deps.provisioner.status) return c.json({ error: "Status unavailable" }, 503);
        return c.json(await deps.provisioner.status(target, req.machineId));
      }
      if (req.action === "price") return c.json(await deps.provisioner.price(target, req.payer));
      return c.json(await deps.provisioner.allocate(target, req.terms));
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return c.json({ error: "Invalid request" }, 400);
      console.warn("[assigned-computers] request unavailable", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "Computer unavailable" }, 503);
    }
  });
  return app;
}

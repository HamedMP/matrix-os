import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { DesktopMoveSchema } from "@matrix-os/contracts/work-computers";
import { desktopMoveSignature } from "@matrix-os/contracts/work-computer-host";
import { timingSafeStringEquals } from "../security/timing-safe.js";
import { OsViewStateConflictError, type OsViewStateRepository } from "../os-view-state/repository.js";

export function assignedDesktopInput(env: NodeJS.ProcessEnv, desktop: Pick<OsViewStateRepository, "getOrCreate" | "patch">,
  enabled: () => Promise<boolean>) {
  const app = new Hono();
  app.post("/api/internal/assigned-computers/desktop-move", bodyLimit({ maxSize: 8192 }), async c => {
    c.header("Cache-Control", "private, no-store");
    const signature = c.req.header("x-matrix-desktop-signature");
    if (!env.UPGRADE_TOKEN || !signature || !/^[a-f0-9]{64}$/.test(signature)) return c.body(null, 403);
    const body = await c.req.text();
    if (!timingSafeStringEquals(signature, desktopMoveSignature(env.UPGRADE_TOKEN, body))) return c.body(null, 403);
    try {
      const input = DesktopMoveSchema.parse(JSON.parse(body));
      const expiresIn = Date.parse(input.expiresAt) - Date.now();
      if (input.ownerId !== env.MATRIX_CLERK_USER_ID || input.machineId !== env.MATRIX_MACHINE_ID || input.runtimeSlot !== env.MATRIX_RUNTIME_SLOT
        || expiresIn <= 0 || expiresIn > 10_000 || !await enabled()) return c.body(null, 403);
      const current = await desktop.getOrCreate(input.ownerId);
      if (current.revision !== input.revision || !current.document.desktop.icons.some(i => i.path === input.icon)) return c.body(null, 409);
      const icons = current.document.desktop.icons.map(icon => icon.path === input.icon ? { ...icon, x: input.x, y: input.y } : icon);
      await desktop.patch(input.ownerId, { baseRevision: input.revision, mutationId: `osvm_${input.mutationId.replaceAll("-", "")}`, patch: { desktop: { icons } } });
      return c.body(null, 204);
    } catch (error: unknown) {
      if (error instanceof OsViewStateConflictError) return c.body(null, 409);
      console.warn("[assigned-desktop] move failed", error instanceof Error ? error.name : "UnknownError");
      return c.body(null, 503);
    }
  });
  return app;
}

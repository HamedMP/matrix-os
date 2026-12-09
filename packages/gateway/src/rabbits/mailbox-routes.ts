import type { Context, Hono, MiddlewareHandler } from "hono";
import { MailIdentities, MailboxScope, MailboxUpdate, RabbitIdSchema } from "@matrix-os/contracts/rabbits";
import { isInteractiveOwnerPrincipal, type RequestPrincipal } from "../request-principal.js";
import { RabbitError } from "./errors.js";
import type { EmployeeMailboxes } from "./mailboxes.js";

export function registerEmployeeMailboxes(routes: Hono, mail: EmployeeMailboxes | undefined,
  principal: (c: Context) => RequestPrincipal & { scopes?: readonly string[] }, limit: MiddlewareHandler) {
  async function access(c: Context) {
    const p = principal(c);
    if (p.scopes || !isInteractiveOwnerPrincipal(c, p)) throw new RabbitError("forbidden");
    const id = RabbitIdSchema.safeParse(c.req.param("rabbitId"));
    if (!id.success) throw new RabbitError("invalid_request");
    if (!mail) throw new RabbitError("unavailable");
    const scope = MailboxScope.safeParse({ organizationId: c.req.query("organizationId") });
    if (!scope.success) throw new RabbitError("invalid_request");
    const state = await mail.current(p.userId, id.data, scope.data.organizationId ?? null);
    if (!state) throw new RabbitError("not_found");
    c.header("Cache-Control", "private, no-store");
    return { owner: p.userId, id: id.data, state, mail, organization: scope.data.organizationId ?? null,
      signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(25_000)]) };
  }
  const path = "/api/rabbits/:rabbitId/mailbox";
  routes.get(path, async c => c.json((await access(c)).state));
  routes.get(path + "/accounts", async c => {
    const a = await access(c);
    return c.json({ accounts: await a.mail.accounts(a.owner, a.signal) });
  });
  routes.get(path + "/identities", async c => {
    const a = await access(c);
    const q = MailIdentities.extend(MailboxScope.shape).safeParse(c.req.query());
    if (!q.success) throw new RabbitError("invalid_request");
    return c.json(await a.mail.identities(a.owner, q.data.key, a.signal));
  });
  routes.get(path + "/inbox", async c => {
    const a = await access(c);
    if (!a.state.binding) throw new RabbitError("not_found");
    return c.json(await a.mail.execute(a.owner, a.id, a.state.revision, null, a.signal));
  });
  routes.post(path, limit, async c => {
    const a = await access(c);
    const request = MailboxUpdate.safeParse(await c.req.json());
    if (!request.success) throw new RabbitError("invalid_request");
    return c.json(await a.mail.update(a.owner, a.id, request.data.baseRevision, request.data.selection, a.signal, a.organization));
  });
}

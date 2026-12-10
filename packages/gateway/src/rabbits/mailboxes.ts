import type { OrganizationPrecondition } from "../collaboration/organization-precondition.js";
import { CollaborationAuthorizationError } from "../collaboration/authority-error.js";
import { EMPLOYEE_PREDICATE } from "./repository.js";
import { sql, type Kysely } from "kysely";
import { MailboxSelection, type EmployeeMailboxState } from "@matrix-os/contracts/rabbits";
import { BotBrokerActionError } from "../bots/broker-actions.js";
import { employeeMessage } from "../integrations/employee-mail.js";
import { RabbitError } from "./errors.js";
import { mailAccounts, mailIdentities, readEmployeeInbox, type MailClient } from "./mailbox-provider.js";

type StateRow = { mailbox_revision: number; mailbox: unknown };
function state(row: StateRow): EmployeeMailboxState {
  return { revision: row.mailbox_revision, binding: MailboxSelection.nullable().parse(row.mailbox) };
}
type ScopedRow = StateRow & { scope: "personal" | "org"; organization_id: string | null };
const employee = sql`archived_at IS NULL AND NOT is_matrix_rabbit AND (${EMPLOYEE_PREDICATE})`;

export class EmployeeMailboxes {
  constructor(private readonly db: Kysely<unknown>, private readonly client: MailClient,
    private readonly enabled: () => Promise<boolean>, private readonly membership?: Pick<OrganizationPrecondition, "require">) {}

  private async visible(owner: string, row: ScopedRow) {
    if (row.scope === "personal") return true;
    if (!row.organization_id || !this.membership) return false;
    try {
      await this.membership.require({ organizationId: row.organization_id, actorId: owner });
      return true;
    } catch (error) {
      if (error instanceof CollaborationAuthorizationError && error.code === "not_found") return false;
      throw error;
    }
  }

  async current(owner: string, id: string, organization?: string | null) {
    if (!await this.enabled()) return null;
    const r = await sql<ScopedRow>`SELECT mailbox_revision, mailbox, scope, organization_id FROM rabbit_profiles
      WHERE owner_id = ${owner} AND rabbit_id = ${id} AND ${employee}`.execute(this.db);
    const row = r.rows[0];
    if (!row || (organization !== undefined && (row.organization_id !== organization || (row.scope === "org") !== Boolean(organization)))) return null;
    return await this.visible(owner, row) ? state(row) : null;
  }

  async list(owner: string) {
    if (!await this.enabled()) return [];
    const r = await sql<ScopedRow & { rabbit_id: string; handle: string }>`SELECT mailbox_revision, mailbox, scope, organization_id, rabbit_id, handle FROM rabbit_profiles
      WHERE owner_id = ${owner} AND ${employee} AND mailbox IS NOT NULL ORDER BY rabbit_id LIMIT 100`.execute(this.db);
    const rows = [];
    for (const row of r.rows) {
      if (await this.visible(owner, row)) rows.push({ id: row.rabbit_id, name: row.handle, ...state(row) });
    }
    return rows;
  }

  async accounts(owner: string, signal?: AbortSignal) {
    return (await mailAccounts(this.client, owner, signal)).map(({ key, service, label }) => ({ key, service, label }));
  }

  private async account(owner: string, key: string, signal?: AbortSignal) {
    const a = (await mailAccounts(this.client, owner, signal)).find(row => row.key === key);
    if (!a) throw new RabbitError("forbidden");
    return a;
  }

  async identities(owner: string, key: string, signal?: AbortSignal) {
    return mailIdentities(this.client, owner, await this.account(owner, key, signal), signal);
  }

  async update(owner: string, id: string, base: number, selection: MailboxSelection | null, signal?: AbortSignal, organization?: string | null) {
    if (selection) {
      const account = await this.account(owner, selection.key, signal);
      if (account.service !== selection.service || !(await mailIdentities(this.client, owner, account, signal)).addresses.includes(selection.address)) {
        throw new RabbitError("forbidden");
      }
    }
    const current = await this.current(owner, id, organization);
    if (!current) throw new RabbitError("not_found");
    if (current.revision !== base) throw new RabbitError("conflict");
    const r = await sql<StateRow>`UPDATE rabbit_profiles SET mailbox = ${selection ? JSON.stringify(selection) : null}::jsonb,
      mailbox_revision = mailbox_revision + 1 WHERE owner_id = ${owner} AND rabbit_id = ${id} AND ${employee}
      AND mailbox_revision = ${base}
      ${organization === undefined ? sql`` : sql`AND scope = ${organization ? "org" : "personal"} AND organization_id IS NOT DISTINCT FROM ${organization}`}
      RETURNING mailbox_revision, mailbox`.execute(this.db);
    if (!r.rows[0]) throw new RabbitError("conflict");
    return state(r.rows[0]);
  }

  async execute(owner: string, id: string, revision: number, send: unknown | null, signal?: AbortSignal, guard?: (s: AbortSignal) => Promise<void>) {
    const check = async () => {
      const s = await this.current(owner, id);
      if (!s?.binding || s.revision !== revision || (send !== null && !s.binding.send)) throw new BotBrokerActionError("not_granted");
      return s.binding;
    };
    const binding = await check();
    const a = await this.account(owner, binding.key, signal);
    if (!(await mailIdentities(this.client, owner, a, signal)).addresses.includes(binding.address)) throw new BotBrokerActionError("not_granted");
    if (send === null) {
      const messages = await readEmployeeInbox(this.client, owner, a, binding.address, signal);
      await check();
      if (guard) await guard(signal ?? AbortSignal.timeout(10_000));
      return { messages };
    }
    const params = { ...employeeMessage.parse(send), from: binding.address };
    await this.client.call(owner, { ...a, action: "send_employee_mail", read: false, params,
      beforeSend: async s => { await check(); await guard?.(s); } }, signal);
    return { accepted: true };
  }
}
